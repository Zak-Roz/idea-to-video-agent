/**
 * Everything a stage needs while a run is in progress: where files go, how to
 * reach the providers (through the cache and the cost cap), and how to record
 * events and gate results. Stages receive a `RunContext` and stay plain
 * functions; the graph only wires them together.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  Billed,
  CostEntry,
  GateResult,
  ImageRequest,
  ImageResponse,
  LlmRequest,
  MediaRef,
  ModelConfig,
  ProviderGateway,
  RunEvent,
  StageName,
  SttRequest,
  SttResponse,
  TtsRequest,
  TtsResponse,
  VideoRequest,
  VideoResponse,
} from "../contracts/index.js";
import { LIMITS } from "../contracts/index.js";
import { ArtifactCache } from "./cache.js";
import { BudgetExceeded } from "./errors.js";
import { sha256, sha256File } from "./hash.js";
import type { Tools } from "./media.js";
import { type Services, type Sleep, withTransportRetries } from "./services.js";

/** Bump when a stage changes what it asks a provider for, so old cache entries stop matching. */
export const STAGE_VERSION = 2;

type EventBody = RunEvent extends infer E
  ? E extends RunEvent
    ? Omit<E, "ts" | "runId">
    : never
  : never;

export interface RunOptions {
  quality: "draft" | "final";
  maxCostUsd: number;
  /** Read from the cache only what this run wrote itself (SPEC.md, section 9). */
  fresh: boolean;
  /** Put the scene's own sound under the film (SPEC.md, section 4); false is `--no-sound`. */
  sceneSound: boolean;
  /**
   * How many full sets of attempts each stage may use: 1, plus one for every
   * `--resume` after a failed gate (SPEC.md, section 8).
   */
  rounds: number;
}

/** The options stored in `input.json`; `rounds` is derived again on every resume. */
export function storedOptions(options: RunOptions): Omit<RunOptions, "rounds"> {
  return {
    quality: options.quality,
    maxCostUsd: options.maxCostUsd,
    fresh: options.fresh,
    sceneSound: options.sceneSound,
  };
}

export interface RunContextInit {
  runId: string;
  runDir: string;
  cacheDir: string;
  gateway: ProviderGateway;
  models: ModelConfig;
  tools: Tools;
  options: RunOptions;
  secrets: readonly string[];
  sleep: Sleep;
  now: () => Date;
}

/** Replaces every secret, raw or JSON-escaped, in a piece of text. */
export function redactWith(secrets: readonly string[], text: string): string {
  let out = text;
  for (const secret of secrets) {
    if (secret === "") continue;
    out = out.split(secret).join("[redacted]");
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) out = out.split(escaped).join("[redacted]");
  }
  return out;
}

/**
 * True when a link that runs out at `expiresAt` still works for at least
 * `LIMITS.linkSafetyMarginSec` from `now` (SPEC.md, sections 8 and 9).
 */
export function linkUsable(expiresAt: string | undefined, now: Date): boolean {
  if (expiresAt === undefined) return false;
  const ms = Date.parse(expiresAt);
  return !Number.isNaN(ms) && ms - now.getTime() > LIMITS.linkSafetyMarginSec * 1000;
}

export class RunContext {
  readonly runId: string;
  readonly runDir: string;
  readonly gateway: ProviderGateway;
  readonly models: ModelConfig;
  readonly tools: Tools;
  readonly options: RunOptions;
  readonly services: Services;
  readonly now: () => Date;

  private readonly cache: ArtifactCache;
  private readonly secrets: readonly string[];
  private readonly sleep: Sleep;
  private readonly eventsPath: string;
  private readonly artifactsPath: string;
  private spentUsd: number;
  private lastTs = 0;

  constructor(init: RunContextInit) {
    this.runId = init.runId;
    this.runDir = init.runDir;
    this.gateway = init.gateway;
    this.models = init.models;
    this.tools = init.tools;
    this.options = init.options;
    this.secrets = init.secrets;
    this.sleep = init.sleep;
    this.now = init.now;
    this.cache = new ArtifactCache(init.cacheDir);
    this.eventsPath = join(init.runDir, "events.jsonl");
    this.artifactsPath = join(init.runDir, "artifacts.jsonl");
    this.spentUsd = this.costsSoFar().reduce((sum, entry) => sum + entry.usd, 0);
    this.services = {
      llm: (stage, request, attempt) => this.llm(stage, request, attempt),
      tts: (stage, request) => this.tts(stage, request),
      stt: (stage, request) => this.stt(stage, request),
      image: (stage, request) => this.image(stage, request),
      video: (stage, request) => this.video(stage, request),
    };
  }

  /** Attempts a stage may use in this run: its set from `ATTEMPTS`, once per round. */
  allowed(perRound: number): number {
    return perRound * this.options.rounds;
  }

  abs(relPath: string): string {
    return join(this.runDir, relPath);
  }

  redact(text: string): string {
    return redactWith(this.secrets, text);
  }

  /** Appends one event. Timestamps never go backwards, so the log stays ordered. */
  emit(body: EventBody): void {
    const ms = Math.max(this.now().getTime(), this.lastTs);
    this.lastTs = ms;
    const event = { ts: new Date(ms).toISOString(), runId: this.runId, ...body };
    appendFileSync(this.eventsPath, `${this.redact(JSON.stringify(event))}\n`);
  }

  readEvents(): RunEvent[] {
    if (!existsSync(this.eventsPath)) return [];
    return readFileSync(this.eventsPath, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as RunEvent);
  }

  private costsSoFar(): CostEntry[] {
    return this.readEvents().flatMap((event) => (event.type === "cost" ? [event.entry] : []));
  }

  gate(result: GateResult): GateResult {
    const clean: GateResult = {
      ...result,
      details: this.redact(result.details),
    };
    this.emit({ type: "gate", result: clean });
    return clean;
  }

  attempt(stage: StageName, attempt: number, shotId?: string): void {
    this.emit(
      shotId === undefined
        ? { type: "attempt", stage, attempt }
        : { type: "attempt", stage, attempt, shotId },
    );
  }

  async writeJson(relPath: string, value: unknown): Promise<void> {
    const path = this.abs(relPath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${this.redact(JSON.stringify(value, null, 2))}\n`);
  }

  /** Writes bytes (or takes a file already written) and describes it as a `MediaRef`. */
  async media(relPath: string, model: string, bytes?: Uint8Array): Promise<MediaRef> {
    const path = this.abs(relPath);
    if (bytes !== undefined) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    const data = bytes ?? new Uint8Array(await readFile(path));
    const ref: MediaRef = { path: relPath, sha256: sha256(data), bytes: data.byteLength, model };
    // Recorded as soon as the file exists, so a stage that fails after writing
    // media still has its files in the manifest (SPEC.md, section 5).
    appendFileSync(this.artifactsPath, `${JSON.stringify(ref)}\n`);
    return ref;
  }

  /** Every media file described by `media()` in this run, resumed parts included, in write order. */
  readArtifacts(): MediaRef[] {
    if (!existsSync(this.artifactsPath)) return [];
    return readFileSync(this.artifactsPath, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as MediaRef);
  }

  // ---- paid calls -------------------------------------------------------

  private async paid<T extends Billed>(args: {
    stage: StageName;
    model: string;
    key: unknown;
    estimateUsd: number;
    call: () => Promise<T>;
    toCache: (response: T) => { json: unknown; blob?: Uint8Array };
    fromCache: (json: unknown, blob: Uint8Array | undefined) => T;
    /** A response that fails this is paid for but never stored, so asking again is a new call. */
    cacheable?: (response: T) => boolean;
    /** A stored response that fails this is not replayed: the call is made again. */
    reusable?: (response: T) => boolean;
  }): Promise<T> {
    const key = ArtifactCache.key({ version: STAGE_VERSION, ...(args.key as object) });
    const hit = await this.cache.get(key, this.options.fresh ? { onlyWrittenBy: this.runId } : {});
    if (hit !== null) {
      const cached = args.fromCache(hit.json, hit.blob);
      if (args.reusable === undefined || args.reusable(cached)) {
        this.emit({ type: "cache_hit", stage: args.stage, model: args.model });
        return cached;
      }
    }
    const response = await withTransportRetries(args.call, {
      sleep: this.sleep,
      beforeTry: () => {
        if (this.spentUsd + args.estimateUsd > this.options.maxCostUsd + 1e-9) {
          throw new BudgetExceeded(
            args.stage,
            `The cost cap of ${this.options.maxCostUsd.toFixed(2)} USD would be exceeded: ` +
              `${this.spentUsd.toFixed(3)} USD spent, the next call to ${args.model} ` +
              `is estimated at ${args.estimateUsd.toFixed(3)} USD.`,
          );
        }
      },
      onError: (error, willRetry) => {
        this.emit({
          type: "error",
          stage: args.stage,
          message: `${args.model}: ${error.kind}: ${error.message || "provider error"}`,
          retryable: willRetry,
        });
      },
    });
    const reported = response.costUsd;
    const entry: CostEntry = {
      stage: args.stage,
      model: args.model,
      usd: reported ?? args.estimateUsd,
      source: reported === null ? "estimated" : "reported",
    };
    this.spentUsd += entry.usd;
    this.emit({ type: "cost", entry });
    if (args.cacheable === undefined || args.cacheable(response)) {
      await this.cache.put(key, args.toCache(response), this.runId);
    }
    return response;
  }

  private async hashes(paths: readonly string[]): Promise<string[]> {
    return Promise.all(paths.map((path) => sha256File(path)));
  }

  private async llm(stage: StageName, request: LlmRequest, attempt: number): Promise<unknown> {
    const media = request.media ?? [];
    const response = await this.paid({
      stage,
      model: request.model,
      key: {
        stage,
        capability: "llm",
        model: request.model,
        params: { task: request.task, system: request.system ?? null, prompt: request.prompt },
        attempt,
        inputs: await this.hashes(media.map((item) => item.path)),
      },
      estimateUsd: this.gateway.llm.estimateCostUsd(request),
      call: () => this.gateway.llm.generateObject(request),
      toCache: (r) => ({ json: { object: r.object, costUsd: r.costUsd } }),
      fromCache: (json) => json as { object: unknown; costUsd: number | null },
      // An answer outside its schema says nothing; it must not be replayed (SPEC.md, 7.6).
      cacheable: (r) => request.schema.safeParse(r.object).success,
    });
    return response.object;
  }

  private async tts(stage: StageName, request: TtsRequest): Promise<TtsResponse> {
    return this.paid({
      stage,
      model: request.model,
      key: {
        stage,
        capability: "tts",
        model: request.model,
        params: { voice: request.voice, text: request.text },
        attempt: request.attempt,
        inputs: [],
      },
      estimateUsd: this.gateway.tts.estimateCostUsd(request),
      call: () => this.gateway.tts.synthesize(request),
      toCache: (r) => {
        const { audio, ...json } = r;
        return { json, blob: audio };
      },
      fromCache: (json, blob) => ({
        ...(json as Omit<TtsResponse, "audio">),
        audio: blob ?? new Uint8Array(),
      }),
      // A take is only as good as its link: one that has run out, or will
      // soon, cannot drive a talking clip (SPEC.md, section 9).
      reusable: (r) => linkUsable(r.remoteUrlExpiresAt, this.now()),
    });
  }

  private async stt(stage: StageName, request: SttRequest): Promise<SttResponse> {
    return this.paid({
      stage,
      model: request.model,
      key: {
        stage,
        capability: "stt",
        model: request.model,
        params: {},
        attempt: 0,
        inputs: await this.hashes([request.audioPath]),
      },
      estimateUsd: this.gateway.stt.estimateCostUsd(request),
      call: () => this.gateway.stt.transcribe(request),
      toCache: (r) => ({ json: r }),
      fromCache: (json) => json as SttResponse,
    });
  }

  private async image(stage: StageName, request: ImageRequest): Promise<ImageResponse> {
    return this.paid({
      stage,
      model: request.model,
      key: {
        stage,
        capability: "image",
        model: request.model,
        params: { prompt: request.prompt, aspectRatio: request.aspectRatio },
        attempt: request.attempt,
        inputs: await this.hashes(request.referenceImagePaths ?? []),
      },
      estimateUsd: this.gateway.image.estimateCostUsd(request),
      call: () => this.gateway.image.generate(request),
      toCache: (r) => ({ json: { format: r.format, costUsd: r.costUsd }, blob: r.image }),
      fromCache: (json, blob) => ({
        ...(json as { format: ImageResponse["format"]; costUsd: number | null }),
        image: blob ?? new Uint8Array(),
      }),
    });
  }

  private async video(stage: StageName, request: VideoRequest): Promise<VideoResponse> {
    const { imagePath, ...rest } = request;
    const audioPath = request.kind === "audio_driven" ? request.audioPath : undefined;
    const params: Record<string, unknown> = { ...rest };
    delete params.audioPath;
    delete params.attempt;
    delete params.model;
    return this.paid({
      stage,
      model: request.model,
      key: {
        stage,
        capability: "video",
        model: request.model,
        params,
        attempt: request.attempt,
        inputs: await this.hashes(audioPath === undefined ? [imagePath] : [imagePath, audioPath]),
      },
      estimateUsd: this.gateway.video.estimateCostUsd(request),
      call: () => this.gateway.video.generate(request),
      toCache: (r) => {
        const { video, ...json } = r;
        return { json, blob: video };
      },
      fromCache: (json, blob) => ({
        ...(json as Omit<VideoResponse, "video">),
        video: blob ?? new Uint8Array(),
      }),
    });
  }
}
