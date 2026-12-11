/**
 * The real gateway: every capability through OpenRouter (SPEC.md, section 11).
 *
 * Request and response shapes follow the installed `@openrouter/sdk` types,
 * the API reference, and what the live spike of 2026-12-10 showed (SPEC.md,
 * section 11). Speech and the generation cost are requested without the SDK,
 * whose types do not describe the link answer. What was confirmed and what is
 * assumed is listed in `agent-notes/DECISIONS.md`, session 8.
 *
 * The SDK's own retries are switched off: the pipeline decides about retries
 * of a request, so that a transport error is never retried twice over. Once a
 * provider has accepted a request, though, fetching its result is retried here,
 * against the same job or link, and never by sending the paid request again
 * (SPEC.md, section 8): see `fetchAccepted`.
 */
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { type Fetcher, HTTPClient, OpenRouter } from "@openrouter/sdk";
import {
  ConnectionError,
  HTTPClientError,
  OpenRouterError,
  RequestTimeoutError,
} from "@openrouter/sdk/models/errors";
import { z } from "zod";
import type {
  ImageRequest,
  ImageResponse,
  LlmRequest,
  LlmResponse,
  ModelConfig,
  PreflightProblem,
  ProviderGateway,
  SttRequest,
  SttResponse,
  TtsRequest,
  TtsResponse,
  VideoRequest,
  VideoResponse,
} from "../../contracts/index.js";
import { ATTEMPTS, ProviderError } from "../../contracts/index.js";
import { backoffMs } from "../../core/services.js";
import {
  catalogVoices,
  FALLBACK_USD,
  llmEstimateUsd,
  pickResolution,
  speechEstimateUsd,
  type VideoModelEntry,
  videoEstimateFromSkus,
  videoFallbackUsd,
} from "./catalog.js";

export interface OpenRouterOptions {
  /** Absent or empty: preflight reports the missing key and nothing is sent. */
  apiKey: string | undefined;
  /** Name of the variable the key comes from, for messages. */
  keyVariable?: string;
  /** A video job that has not finished in this time is a failed attempt. */
  videoTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * How HTTP requests are sent, by the SDK and for result downloads. Default:
   * the global `fetch`. Unit tests pass a stand-in for the network.
   */
  fetcher?: Fetcher;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
};

async function dataUrl(path: string): Promise<string> {
  const mime = MIME[extname(path).toLowerCase()] ?? "application/octet-stream";
  return `data:${mime};base64,${(await readFile(path)).toString("base64")}`;
}

function audioFormat(path: string): string {
  return extname(path).slice(1).toLowerCase() || "wav";
}

async function streamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function retryAfterSec(headers: Headers): number | undefined {
  const value = headers.get("retry-after");
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, (date - Date.now()) / 1000);
}

/** Turns what the SDK throws into the `ProviderError` the pipeline understands. */
export function toProviderError(error: unknown): unknown {
  if (error instanceof ProviderError) return error;
  if (error instanceof OpenRouterError) {
    const status = error.statusCode;
    const transient = status === 408 || status === 429 || status >= 500;
    const retry = retryAfterSec(error.headers);
    return new ProviderError(transient ? "transport" : "rejected", `${status} ${error.message}`, {
      status,
      ...(retry === undefined ? {} : { retryAfterSec: retry }),
      cause: error,
    });
  }
  // Only a failed connection or a timed-out request is transient. The other
  // client errors (an invalid request, an aborted or unexpected one) would fail
  // the same way again, so they are refusals.
  if (error instanceof ConnectionError || error instanceof RequestTimeoutError) {
    return new ProviderError("transport", error.message, { cause: error });
  }
  if (error instanceof HTTPClientError) {
    return new ProviderError("rejected", `${error.name}: ${error.message}`, { cause: error });
  }
  if (error instanceof Error && /validation/i.test(error.name)) {
    return new ProviderError("rejected", `unexpected response: ${error.message}`, {
      cause: error,
    });
  }
  return error;
}

/** Error codes of a connection that was never made, so no request reached the provider. */
const NOT_SENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

/** True when the cause chain shows the connection was never established. */
export function neverSent(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth += 1) {
    if ("code" in current && typeof current.code === "string" && NOT_SENT_CODES.has(current.code)) {
      return true;
    }
    if (current instanceof AggregateError && current.errors.some((inner) => neverSent(inner))) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

/**
 * Error statuses that say a paid request was not taken on: the server timed
 * out waiting for it (408), refused it for the rate (429) or was not available
 * to take it (503). Any other 5xx (500, 502, 504, a proxy's 52x) can come
 * after the provider did the work, so it is not proof that nothing was paid.
 */
export function declinedUnprocessed(status: number): boolean {
  return status === 408 || status === 429 || status === 503;
}

/**
 * Submits a request that creates a paid job the provider may keep even when
 * its answer is lost (SPEC.md, section 8). Only a failure that shows the job
 * was not created stays a `transport` error for the pipeline to retry: a
 * 408, 429 or 503, or a connection that was never made. A request that may
 * have reached the provider (a timed-out request, a connection dropped
 * mid-way, any other 5xx) is a `timeout`: the attempt fails and nothing is
 * submitted again. The API has no idempotency key to make a repeat safe.
 */
export async function submitOnce<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const mapped = toProviderError(error);
    if (!(mapped instanceof ProviderError) || mapped.kind !== "transport") throw mapped;
    const declined = mapped.status !== undefined && declinedUnprocessed(mapped.status);
    if (declined || neverSent(error)) throw mapped;
    throw new ProviderError(
      "timeout",
      `${what} may have reached the provider, so it is not sent again: ${mapped.message}`,
      { cause: error },
    );
  }
}

/** Any failure while fetching a result: transient ones are `transport`. */
function asFetchError(what: string, error: unknown): ProviderError {
  const mapped = toProviderError(error);
  if (mapped instanceof ProviderError) return mapped;
  const message = error instanceof Error ? error.message || error.name : String(error);
  return new ProviderError("transport", `${what}: ${message}`, { cause: error });
}

/**
 * Fetches the result of a request the provider has already accepted: polls a
 * job, reads a body, downloads a link. A transient failure is retried here,
 * with backoff, against the same job or link; the paid request is never sent
 * again. When the result still cannot be fetched the error is a `timeout`,
 * which the pipeline does not retry as a transport error (SPEC.md, section 8).
 * `retries: 0` is for a body that can be read only once.
 */
export async function fetchAccepted<T>(
  what: string,
  call: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
  retries: number = ATTEMPTS.transportRetries,
): Promise<T> {
  for (let retry = 0; ; retry += 1) {
    try {
      return await call();
    } catch (error) {
      const failure = asFetchError(what, error);
      if (failure.kind !== "transport" || retry >= retries) {
        throw new ProviderError(
          "timeout",
          `${what} could not be fetched after ${retry + 1} tries: ${failure.message}`,
          { cause: error },
        );
      }
      await sleep(backoffMs(retry, failure.retryAfterSec));
    }
  }
}

const API_BASE = "https://openrouter.ai/api/v1";
const MAX_REDIRECTS = 3;
/** The longest a plain request (speech, its download, a generation record) may take. */
const REQUEST_TIMEOUT_MS = 120_000;

/** The JSON answer of `POST /audio/speech` with `output_delivery: "url"`. */
const SpeechLinkSchema = z.object({
  url: z.string().min(1),
  expires_at: z.union([z.string(), z.number()]).optional(),
  media_type: z.string().optional(),
});

const GenerationCostSchema = z.object({
  data: z.object({ total_cost: z.number().min(0) }),
});

/** What a speech answer's `media_type` means for the file; null for a format the pipeline cannot use. */
export function speechFormat(mediaType: string | undefined): TtsResponse["format"] | null {
  if (mediaType === undefined || mediaType === "") return "mp3";
  const type = mediaType.toLowerCase();
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("wav")) return "wav";
  return null;
}

/**
 * `expires_at` as an ISO time. The documentation does not say whether it is
 * an ISO string or a Unix time; both are read. When it is missing, the
 * documented lifetime of 24 hours is assumed, less one hour.
 */
export function expiryOf(value: string | number | undefined, now: Date = new Date()): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  if (typeof value === "string") {
    const asNumber = Number(value);
    if (value.trim() !== "" && Number.isFinite(asNumber)) return expiryOf(asNumber, now);
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return new Date(ms).toISOString();
  }
  return new Date(now.getTime() + 23 * 60 * 60 * 1000).toISOString();
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** A failed HTTP answer as a `ProviderError`: 408, 429 and 5xx are transient. */
async function httpError(what: string, response: Response): Promise<ProviderError> {
  const status = response.status;
  const transient = status === 408 || status === 429 || status >= 500;
  const body = (await response.text().catch(() => "")).slice(0, 500);
  const retry = retryAfterSec(response.headers);
  return new ProviderError(
    transient ? "transport" : "rejected",
    `${what}: HTTP ${status}${body ? ` ${body}` : ""}`,
    { status, ...(retry === undefined ? {} : { retryAfterSec: retry }) },
  );
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part !== null && typeof part === "object" && "text" in part ? String(part.text) : "",
      )
      .join("");
  }
  return "";
}

/**
 * The body of `POST /videos` (SPEC.md, section 11). The talking models take
 * the keyframe and the take's link in `input_references`, and no
 * `frame_images` and no duration: the clip is as long as the audio. The
 * establishing models take the keyframe as the first frame, a whole number of
 * seconds, and `generate_audio` as the request's `sound` (v0.7). The resolution comes from the quality and what the
 * model's catalog entry offers; an aspect ratio is sent only to a model whose
 * entry lists aspect ratios.
 */
export function buildVideoBody(
  request: VideoRequest,
  entry: VideoModelEntry,
  imageUrl: string,
): Record<string, unknown> {
  const resolution = pickResolution(entry.supportedResolutions, request.quality);
  const common: Record<string, unknown> = {
    model: request.model,
    ...((entry.supportedAspectRatios ?? []).length > 0 ? { aspectRatio: request.aspectRatio } : {}),
    ...(resolution === undefined ? {} : { resolution }),
  };
  if (request.kind === "audio_driven") {
    if (!request.audioUrl.startsWith("https://")) {
      throw new ProviderError("rejected", "the take's link must be an HTTPS URL");
    }
    return {
      ...common,
      inputReferences: [
        { type: "image_url", imageUrl: { url: imageUrl } },
        { type: "audio_url", audioUrl: { url: request.audioUrl } },
      ],
      ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
    };
  }
  return {
    ...common,
    frameImages: [{ type: "image_url", imageUrl: { url: imageUrl }, frameType: "first_frame" }],
    prompt: request.prompt,
    duration: Math.max(1, Math.round(request.durationSec)),
    generateAudio: request.sound,
  };
}

export function createOpenRouterGateway(options: OpenRouterOptions): ProviderGateway {
  const keyVariable = options.keyVariable ?? "OPENROUTER_API_KEY";
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const videoTimeoutMs = options.videoTimeoutMs ?? 10 * 60 * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 5000;
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  let client: OpenRouter | null = null;
  const apiKey = (): string => {
    if (options.apiKey === undefined || options.apiKey === "") {
      throw new ProviderError("rejected", `The API key is missing: set ${keyVariable}.`);
    }
    return options.apiKey;
  };
  const sdk = (): OpenRouter => {
    const key = apiKey();
    client ??= new OpenRouter({
      apiKey: key,
      retryConfig: { strategy: "none" },
      timeoutMs: 120_000,
      httpClient: new HTTPClient({ fetcher }),
    });
    return client;
  };

  async function generateObject(request: LlmRequest): Promise<LlmResponse> {
    const parts: unknown[] = [{ type: "text", text: request.prompt }];
    for (const media of request.media ?? []) {
      if (media.kind === "image") {
        parts.push({ type: "image_url", imageUrl: { url: await dataUrl(media.path) } });
      } else if (media.kind === "audio") {
        const data = (await readFile(media.path)).toString("base64");
        parts.push({ type: "input_audio", inputAudio: { data, format: audioFormat(media.path) } });
      } else {
        // Unverified (V-open item 2): native video input to the judge.
        parts.push({ type: "video_url", videoUrl: { url: await dataUrl(media.path) } });
      }
    }
    const messages: unknown[] = [];
    if (request.system !== undefined) messages.push({ role: "system", content: request.system });
    messages.push({ role: "user", content: parts });

    const result = await submitOnce(`request to ${request.model}`, () =>
      sdk().chat.send({
        chatRequest: {
          model: request.model,
          messages: messages as never,
          stream: false,
          temperature: 0,
          responseFormat: {
            type: "json_schema",
            jsonSchema: {
              name: request.task,
              strict: true,
              schema: z.toJSONSchema(request.schema) as Record<string, unknown>,
            },
          },
        },
      }),
    );
    const content = textOf(result.choices[0]?.message.content);
    let object: unknown;
    try {
      object = JSON.parse(content);
    } catch {
      throw new ProviderError("rejected", `${request.model} did not return JSON`);
    }
    return { object, costUsd: result.usage?.cost ?? null };
  }

  /**
   * Speech (SPEC.md, section 11). Asked for as `mp3` with
   * `output_delivery: "url"`, the answer is JSON with a signed `url`,
   * `expires_at` and `media_type`; the SDK's types describe only the raw audio
   * answer, so the request is made here. The bytes are downloaded from the
   * link, following its one redirect; the address it leads to is kept as the
   * take's link, because one talking model refuses a redirect. An answer with
   * no link is a refused request. The cost is `total_cost` of the generation
   * named by the `X-Generation-Id` header.
   */
  async function synthesize(request: TtsRequest): Promise<TtsResponse> {
    const key = apiKey();
    let response: Response;
    try {
      response = await fetcher(`${API_BASE}/audio/speech`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          input: request.text,
          voice: request.voice,
          response_format: "mp3",
          output_delivery: "url",
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // A take is billed once the provider has the request, and the answer may
      // be lost after that. Only a connection that was never made is sent
      // again; a timed-out or dropped request ends the attempt (SPEC.md, 8).
      if (neverSent(error)) {
        throw new ProviderError("transport", `speech request: ${describe(error)}`, {
          cause: error,
        });
      }
      throw new ProviderError(
        "timeout",
        `speech request may have reached the provider, so it is not sent again: ${describe(error)}`,
        { cause: error },
      );
    }
    if (response.status >= 500 && !declinedUnprocessed(response.status)) {
      const failure = await httpError("speech request", response);
      throw new ProviderError(
        "timeout",
        `${failure.message} (the take may have been made, so it is not asked for again)`,
        { status: response.status },
      );
    }
    if (!response.ok) throw await httpError("speech request", response);

    const contentType = response.headers.get("content-type") ?? "";
    const answer = contentType.includes("json")
      ? SpeechLinkSchema.safeParse(await response.json().catch(() => null))
      : null;
    if (answer === null || !answer.success) {
      throw new ProviderError(
        "rejected",
        `${request.model} answered without a link to the take (${contentType || "no content type"})`,
      );
    }
    const format = speechFormat(answer.data.media_type);
    if (format === null) {
      throw new ProviderError(
        "rejected",
        `${request.model} answered with ${answer.data.media_type}, not mp3 or wav`,
      );
    }
    const { bytes, finalUrl } = await fetchAccepted(
      "speech download",
      () => downloadFollowingRedirects(answer.data.url),
      sleep,
    );
    const generationId = response.headers.get("x-generation-id");
    return {
      audio: bytes,
      format,
      costUsd: generationId === null ? null : await generationCost(generationId),
      remoteUrl: finalUrl,
      remoteUrlExpiresAt: expiryOf(answer.data.expires_at),
    };
  }

  /**
   * GETs a link without letting fetch follow redirects, so that the address
   * the bytes really come from is known. Signed links need no key, and none is
   * sent to the storage host.
   */
  async function downloadFollowingRedirects(
    url: string,
  ): Promise<{ bytes: Uint8Array; finalUrl: string }> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetcher(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location !== null) {
        current = new URL(location, current).toString();
        continue;
      }
      if (!response.ok) throw await httpError("download", response);
      return { bytes: new Uint8Array(await response.arrayBuffer()), finalUrl: current };
    }
    throw new ProviderError("rejected", `more than ${MAX_REDIRECTS} redirects from ${url}`);
  }

  /**
   * `total_cost` of a generation (`GET /generation?id=`), or null when it
   * cannot be read: the estimate stands in. Read without the SDK's model of
   * the answer, which requires some forty other fields; only this one is used.
   */
  async function generationCost(id: string): Promise<number | null> {
    try {
      const answer = await fetchAccepted(
        `generation ${id}`,
        async () => {
          const response = await fetcher(`${API_BASE}/generation?id=${encodeURIComponent(id)}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${apiKey()}`, Accept: "application/json" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          // The record may not exist yet just after the call: a 404 is asked again.
          if (response.status === 404) {
            throw new ProviderError("transport", "generation not recorded yet");
          }
          if (!response.ok) throw await httpError("generation", response);
          return GenerationCostSchema.parse(await response.json());
        },
        sleep,
      );
      return answer.data.total_cost;
    } catch {
      return null;
    }
  }

  async function transcribe(request: SttRequest): Promise<SttResponse> {
    // No prompt, hint or key terms: the recognizer is not told what to expect.
    const data = (await readFile(request.audioPath)).toString("base64");
    const result = await submitOnce(`transcription by ${request.model}`, () =>
      sdk().stt.createTranscription({
        sttRequest: {
          model: request.model,
          inputAudio: { data, format: audioFormat(request.audioPath) },
          language: "en",
          responseFormat: "verbose_json",
          timestampGranularities: ["word"],
        },
      }),
    );
    // Whisper puts a space before every word (SPEC.md, section 11).
    const words = (result.words ?? [])
      .filter((word) => word.type === undefined || word.type === "word")
      .map((word) => ({ text: word.word.trim(), startSec: word.start, endSec: word.end }))
      .filter((word) => word.text !== "");
    return { text: result.text, words, costUsd: result.usage?.cost ?? null };
  }

  async function generateImage(request: ImageRequest): Promise<ImageResponse> {
    const references = await Promise.all(
      (request.referenceImagePaths ?? []).map(async (path) => ({
        type: "image_url" as const,
        imageUrl: { url: await dataUrl(path) },
      })),
    );
    const result = await submitOnce(`image request to ${request.model}`, () =>
      sdk().images.generate({
        imageGenerationRequest: {
          model: request.model,
          prompt: request.prompt,
          aspectRatio: request.aspectRatio,
          outputFormat: "png",
          n: 1,
          ...(references.length > 0 ? { inputReferences: references } : {}),
        },
      }),
    );
    const item = result.data[0];
    let bytes: Uint8Array;
    if (item?.b64Json !== undefined) {
      bytes = new Uint8Array(Buffer.from(item.b64Json, "base64"));
    } else if (item?.url !== undefined) {
      const url = item.url;
      bytes = await fetchAccepted(
        "image download",
        async () => {
          const response = await fetcher(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
          if (!response.ok) {
            const transient = response.status === 408 || response.status === 429;
            throw new ProviderError(
              transient || response.status >= 500 ? "transport" : "rejected",
              `HTTP ${response.status}`,
            );
          }
          return new Uint8Array(await response.arrayBuffer());
        },
        sleep,
      );
    } else {
      throw new ProviderError("rejected", `${request.model} returned no image`);
    }
    // The real model answers JPEG even when PNG is asked for: the bytes decide.
    const format = bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpeg" : "png";
    return { image: bytes, format, costUsd: result.usage?.cost ?? null };
  }

  /**
   * The video models' catalog entries, read once per gateway. Unreachable is
   * a transport error: nothing has been paid for yet, so it may be retried.
   */
  let videoCatalog: Map<string, VideoModelEntry> | null = null;
  async function videoModels(): Promise<Map<string, VideoModelEntry>> {
    if (videoCatalog !== null) return videoCatalog;
    const listed = await fetchAccepted(
      "video model catalog",
      () => sdk().videoGeneration.listVideosModels(),
      sleep,
    ).catch((error: unknown) => {
      throw new ProviderError("transport", describe(error), { cause: error });
    });
    videoCatalog = new Map(
      listed.data.map((model) => [
        model.id,
        {
          id: model.id,
          supportedResolutions: model.supportedResolutions ?? null,
          supportedAspectRatios: model.supportedAspectRatios ?? null,
          pricingSkus: model.pricingSkus ?? null,
        },
      ]),
    );
    return videoCatalog;
  }

  async function videoBody(request: VideoRequest): Promise<Record<string, unknown>> {
    const entry = (await videoModels()).get(request.model);
    if (entry === undefined) {
      throw new ProviderError("rejected", `${request.model} is not in the video model catalog`);
    }
    return buildVideoBody(request, entry, await dataUrl(request.imagePath));
  }

  async function generateVideo(request: VideoRequest): Promise<VideoResponse> {
    const body = await videoBody(request);
    const job = await submitOnce(`video request to ${request.model}`, () =>
      sdk().videoGeneration.generate({ videoGenerationRequest: body as never }),
    );

    const deadline = Date.now() + videoTimeoutMs;
    let status = job;
    while (status.status !== "completed") {
      if (["failed", "cancelled", "expired"].includes(status.status)) {
        throw new ProviderError("rejected", `video job ${status.status}: ${status.error ?? ""}`);
      }
      if (Date.now() > deadline) {
        throw new ProviderError("timeout", `video job ${job.id} did not finish in time`);
      }
      await sleep(pollIntervalMs);
      // The job exists and is paid for: a failed poll asks about the same job again.
      status = await fetchAccepted(
        `video job ${job.id} status`,
        () => sdk().videoGeneration.getGeneration({ jobId: job.id }),
        sleep,
      );
    }
    const video = await fetchAccepted(
      `video job ${job.id} download`,
      async () =>
        streamBytes(await sdk().videoGeneration.getVideoContent({ jobId: job.id, index: 0 })),
      sleep,
    );
    const remoteUrl = status.urls?.[0];
    return {
      video,
      costUsd: status.usage?.cost ?? null,
      ...(remoteUrl === undefined ? {} : { remoteUrl }),
      ...(status.expiresAt === undefined
        ? {}
        : { remoteUrlExpiresAt: new Date(status.expiresAt * 1000).toISOString() }),
    };
  }

  async function preflight(models: ModelConfig): Promise<PreflightProblem[]> {
    if (options.apiKey === undefined || options.apiKey === "") {
      return [{ kind: "missing_key", detail: keyVariable }];
    }
    const known = new Set<string>();
    let speechVoices: Set<string> | null = null;
    try {
      const client = sdk();
      for await (const page of await client.models.list()) {
        for (const model of page.result.data) known.add(model.id);
      }
      for (const model of (await videoModels()).keys()) known.add(model);
      for (const model of (await client.tts.listModels()).data) {
        known.add(model.id);
        if (model.id === models.speech) speechVoices = catalogVoices(model);
      }
      for (const model of (await client.stt.listModels()).data) known.add(model.id);
      for (const model of (await client.images.listModels()).data) known.add(model.id);
    } catch (error) {
      const mapped = toProviderError(error);
      const message = mapped instanceof Error ? mapped.message : String(mapped);
      return [{ kind: "unreachable", detail: message }];
    }
    const slugs = [
      models.script,
      models.judge,
      models.speech,
      ...models.recognizers,
      models.recognizerTieBreak,
      models.keyframes,
      models.dialogueClip.primary,
      models.dialogueClip.fallback,
      models.establishingClip.primary,
      models.establishingClip.fallback,
    ];
    const problems: PreflightProblem[] = [...new Set(slugs)]
      .filter((slug) => !known.has(slug))
      .map((slug) => ({ kind: "unknown_model" as const, detail: slug }));
    // A catalog entry that lists no voices cannot rule one out.
    const offered: Set<string> | null = speechVoices;
    if (offered !== null) {
      for (const voice of [...models.voices.female, ...models.voices.male]) {
        if (!offered.has(voice)) problems.push({ kind: "unknown_voice", detail: voice });
      }
    }
    return problems;
  }

  /** From the model's price list once the catalog has been read, else from SPEC section 11. */
  function estimateVideoUsd(request: VideoRequest): number {
    const entry = videoCatalog?.get(request.model);
    if (entry !== undefined) {
      const resolution = pickResolution(entry.supportedResolutions, request.quality);
      const fromSkus = videoEstimateFromSkus(
        entry.pricingSkus,
        resolution,
        Math.ceil(request.durationSec),
        1,
      );
      if (fromSkus !== null) return fromSkus;
    }
    return videoFallbackUsd(request);
  }

  return {
    name: "openrouter",
    llm: { estimateCostUsd: (request) => llmEstimateUsd(request.task), generateObject },
    tts: { estimateCostUsd: (request) => speechEstimateUsd(request.text), synthesize },
    stt: { estimateCostUsd: () => FALLBACK_USD.recognizer, transcribe },
    image: { estimateCostUsd: () => FALLBACK_USD.keyframe, generate: generateImage },
    video: { estimateCostUsd: estimateVideoUsd, generate: generateVideo },
    preflight,
  };
}
