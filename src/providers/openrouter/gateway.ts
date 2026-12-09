/**
 * The real gateway: every capability through OpenRouter (SPEC.md, section 11).
 *
 * Request and response shapes follow the installed `@openrouter/sdk` types.
 * The behaviour listed in SPEC.md 11 as V1 to V7 (how the audio-driven model
 * takes its audio, word timestamps, where cost is reported, polling) is
 * unverified until a live spike with a key; the points that depend on it are
 * marked "unverified".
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

/**
 * Rough prices used only when a response reports no cost, and for the cost
 * cap check before a call. Deliberately on the high side; to be replaced by
 * catalog prices after the live spike (V6).
 */
export const ESTIMATED_USD = {
  llm: 0.02,
  tts: 0.05,
  stt: 0.01,
  image: 0.06,
  audioDrivenPerSec: 0.1,
  imageToVideoPerSec: 0.06,
} as const;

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

async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toProviderError(error);
  }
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
 * Submits a request that creates a paid job the provider may keep even when
 * its answer is lost (SPEC.md, section 8). Only a failure that shows the job
 * was not created stays a `transport` error for the pipeline to retry: an
 * error status other than a gateway timeout, or a connection that was never
 * made. A request that may have reached the provider (a timed-out request, a
 * connection dropped mid-way, a 504) is a `timeout`: the attempt fails and
 * nothing is submitted again. The API has no idempotency key to make a
 * repeat safe.
 */
export async function submitOnce<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const mapped = toProviderError(error);
    if (!(mapped instanceof ProviderError) || mapped.kind !== "transport") throw mapped;
    const answered = mapped.status !== undefined && mapped.status !== 504;
    if (answered || neverSent(error)) throw mapped;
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

export function createOpenRouterGateway(options: OpenRouterOptions): ProviderGateway {
  const keyVariable = options.keyVariable ?? "OPENROUTER_API_KEY";
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const videoTimeoutMs = options.videoTimeoutMs ?? 10 * 60 * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 5000;
  const fetcher: Fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
  let client: OpenRouter | null = null;
  const sdk = (): OpenRouter => {
    if (options.apiKey === undefined || options.apiKey === "") {
      throw new ProviderError("rejected", `The API key is missing: set ${keyVariable}.`);
    }
    client ??= new OpenRouter({
      apiKey: options.apiKey,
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

    const result = await guarded(() =>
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

  async function synthesize(request: TtsRequest): Promise<TtsResponse> {
    // Unverified (V3): voice names and output formats of the speech model.
    const stream = await guarded(() =>
      sdk().tts.createSpeech({
        speechRequest: {
          model: request.model,
          input: request.text,
          voice: request.voice,
          responseFormat: "wav",
        },
      }),
    );
    // The body of an accepted request can be read only once; sending the
    // request again would pay again, so a failure here is a timeout.
    const audio = await fetchAccepted("speech body", () => streamBytes(stream), sleep, 0);
    return { audio, format: "wav", costUsd: null };
  }

  async function transcribe(request: SttRequest): Promise<SttResponse> {
    // No prompt, hint or key terms: the recognizer is not told what to expect.
    const data = (await readFile(request.audioPath)).toString("base64");
    const result = await guarded(() =>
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
    // Unverified (V4): word timestamps in both recognizers' responses.
    const words = (result.words ?? [])
      .filter((word) => word.type === undefined || word.type === "word")
      .map((word) => ({ text: word.word, startSec: word.start, endSec: word.end }));
    return { text: result.text, words, costUsd: result.usage?.cost ?? null };
  }

  async function generateImage(request: ImageRequest): Promise<ImageResponse> {
    const references = await Promise.all(
      (request.referenceImagePaths ?? []).map(async (path) => ({
        type: "image_url" as const,
        imageUrl: { url: await dataUrl(path) },
      })),
    );
    const result = await guarded(() =>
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
          const response = await fetcher(url);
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
    const format = item?.mediaType?.includes("jpeg") === true ? "jpeg" : "png";
    return { image: bytes, format, costUsd: result.usage?.cost ?? null };
  }

  async function generateVideo(request: VideoRequest): Promise<VideoResponse> {
    // Unverified (V1, V2): the audio-driven model's audio input and clip length.
    const firstFrame = {
      type: "image_url" as const,
      imageUrl: { url: await dataUrl(request.imagePath) },
      frameType: "first_frame" as const,
    };
    const body =
      request.kind === "audio_driven"
        ? {
            model: request.model,
            aspectRatio: request.aspectRatio,
            resolution: request.resolution,
            frameImages: [firstFrame],
            inputReferences: [
              { type: "audio_url" as const, audioUrl: { url: await dataUrl(request.audioPath) } },
            ],
            ...(request.prompt === undefined ? {} : { prompt: request.prompt }),
          }
        : {
            model: request.model,
            aspectRatio: request.aspectRatio,
            resolution: request.resolution,
            frameImages: [firstFrame],
            prompt: request.prompt,
            duration: Math.round(request.durationSec),
            generateAudio: false,
          };
    const job = await submitOnce(`video request to ${request.model}`, () =>
      sdk().videoGeneration.generate({ videoGenerationRequest: body as never }),
    );

    // Unverified (V7): polling cadence and result retention.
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
    try {
      const client = sdk();
      for await (const page of await client.models.list()) {
        for (const model of page.result.data) known.add(model.id);
      }
      for (const model of (await client.videoGeneration.listVideosModels()).data) {
        known.add(model.id);
      }
      for (const model of (await client.tts.listModels()).data) known.add(model.id);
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
    return [...new Set(slugs)]
      .filter((slug) => !known.has(slug))
      .map((slug) => ({ kind: "unknown_model" as const, detail: slug }));
  }

  return {
    name: "openrouter",
    llm: { estimateCostUsd: () => ESTIMATED_USD.llm, generateObject },
    tts: { estimateCostUsd: () => ESTIMATED_USD.tts, synthesize },
    stt: { estimateCostUsd: () => ESTIMATED_USD.stt, transcribe },
    image: { estimateCostUsd: () => ESTIMATED_USD.image, generate: generateImage },
    video: {
      estimateCostUsd: (request) =>
        request.durationSec *
        (request.kind === "audio_driven"
          ? ESTIMATED_USD.audioDrivenPerSec
          : ESTIMATED_USD.imageToVideoPerSec),
      generate: generateVideo,
    },
    preflight,
  };
}
