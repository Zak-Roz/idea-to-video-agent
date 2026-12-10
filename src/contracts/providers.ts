/**
 * Capability interfaces between the pipeline and the outside world
 * (SPEC.md, section 12). Two implementations exist: OpenRouter, and the
 * deterministic fake under `test/fakes` used by the offline acceptance tests.
 *
 * Rules that hold for every provider:
 * - A provider call is one paid request. The pipeline decides whether to make
 *   it (cost cap), whether to repeat it (retries) and where the result is
 *   stored (artifact cache). Providers keep no state between calls.
 * - Failures are thrown as `ProviderError`. Anything else thrown from a
 *   provider is a crash and must propagate out of the pipeline unchanged.
 * - Media goes in as absolute file paths and comes back as bytes.
 */
import type { z } from "zod";
import type { VoiceKind, Word } from "./artifacts.js";
import type { LlmTask } from "./model-output.js";

/**
 * - `transport`: timeout, 429 or 5xx. The same call is retried with backoff;
 *   this does not use up an attempt.
 * - `rejected`: the provider refused the request. The attempt has failed.
 * - `timeout`: a generation job did not finish in time. The attempt has failed.
 */
export type ProviderErrorKind = "transport" | "rejected" | "timeout";

export class ProviderError extends Error {
  override readonly name = "ProviderError";
  readonly kind: ProviderErrorKind;
  readonly status: number | undefined;
  readonly retryAfterSec: number | undefined;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: { status?: number; retryAfterSec?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.status = options.status;
    this.retryAfterSec = options.retryAfterSec;
  }
}

/** Cost the provider reported for a call, or null when it reported none. */
export interface Billed {
  costUsd: number | null;
}

export interface MediaInput {
  kind: "image" | "audio" | "video";
  /** Absolute path of a local file. */
  path: string;
}

export interface LlmRequest {
  task: LlmTask;
  model: string;
  system?: string;
  prompt: string;
  /** One of the schemas in `model-output.ts`; sent as the structured-output schema. */
  schema: z.ZodType;
  media?: MediaInput[];
}

export interface LlmResponse extends Billed {
  /** Parsed JSON as the model returned it. The caller validates it with `schema`. */
  object: unknown;
}

export interface LlmProvider {
  estimateCostUsd(request: LlmRequest): number;
  generateObject(request: LlmRequest): Promise<LlmResponse>;
}

export interface TtsRequest {
  model: string;
  voice: string;
  /** Must be byte-identical to `Line.text`. */
  text: string;
  /** 1 for the first take of a run, 2 for the second, and so on. */
  attempt: number;
}

export interface TtsResponse extends Billed {
  audio: Uint8Array;
  format: "wav" | "mp3";
  /**
   * An HTTPS address that serves exactly `audio`, with no redirect in front
   * of it. The talking-video model fetches the take from here: it accepts
   * audio only as a link (SPEC.md, section 11).
   */
  remoteUrl: string;
  /** ISO time after which `remoteUrl` no longer works. */
  remoteUrlExpiresAt: string;
}

export interface TtsProvider {
  estimateCostUsd(request: TtsRequest): number;
  synthesize(request: TtsRequest): Promise<TtsResponse>;
}

/**
 * There is no field for a prompt, hint or key terms: a recognizer must not be
 * told what it is expected to hear (SPEC.md, section 7.1).
 */
export interface SttRequest {
  model: string;
  /** Absolute path of a local audio file. */
  audioPath: string;
}

export interface SttResponse extends Billed {
  text: string;
  /** Word timings in seconds from the start of the file, in spoken order. */
  words: Word[];
}

export interface SttProvider {
  estimateCostUsd(request: SttRequest): number;
  transcribe(request: SttRequest): Promise<SttResponse>;
}

export interface ImageRequest {
  model: string;
  prompt: string;
  aspectRatio: "9:16";
  /** Absolute paths of images the result should stay consistent with. */
  referenceImagePaths?: string[];
  attempt: number;
}

export interface ImageResponse extends Billed {
  image: Uint8Array;
  format: "png" | "jpeg";
}

export interface ImageProvider {
  estimateCostUsd(request: ImageRequest): number;
  generate(request: ImageRequest): Promise<ImageResponse>;
}

interface VideoRequestBase {
  model: string;
  /** Absolute path of the keyframe the clip starts from. */
  imagePath: string;
  aspectRatio: "9:16";
  /**
   * `draft`: the lowest resolution the model offers. `final`: 720p, or the
   * lowest one the model offers above it. The provider knows what each model
   * offers; the pipeline does not name resolutions.
   */
  quality: "draft" | "final";
  attempt: number;
}

/** A person in the keyframe speaks the given audio on camera. */
export interface AudioDrivenVideoRequest extends VideoRequestBase {
  kind: "audio_driven";
  /** Absolute path of the raw take: the local copy of what `audioUrl` serves. */
  audioPath: string;
  /** `TtsResponse.remoteUrl` of that take. It must not have run out. */
  audioUrl: string;
  /** Length of that audio; the clip is expected to be about this long. */
  durationSec: number;
  prompt?: string;
}

/** A clip animated from the keyframe, with nobody speaking in it. */
export interface ImageToVideoRequest extends VideoRequestBase {
  kind: "image_to_video";
  prompt: string;
  durationSec: number;
  /**
   * Ask the model for the natural sound of the scene along with the picture.
   * A model may still return a file with no sound, or with voices in it.
   */
  sound: boolean;
}

export type VideoRequest = AudioDrivenVideoRequest | ImageToVideoRequest;

export interface VideoResponse extends Billed {
  video: Uint8Array;
  remoteUrl?: string;
  remoteUrlExpiresAt?: string;
}

export interface VideoProvider {
  estimateCostUsd(request: VideoRequest): number;
  generate(request: VideoRequest): Promise<VideoResponse>;
}

/** Model slugs by role (SPEC.md, section 11). */
export interface ModelConfig {
  script: string;
  /** Vision and audio judge; a different model family from the generators. */
  judge: string;
  speech: string;
  /**
   * Two voices of each kind, named as the speech model's catalog names them.
   * A set of speech attempts uses the first, and the second for its last
   * attempt. A character never gets a voice of the other kind.
   */
  voices: Readonly<Record<VoiceKind, readonly [string, string]>>;
  recognizers: readonly [string, string];
  recognizerTieBreak: string;
  keyframes: string;
  dialogueClip: { primary: string; fallback: string };
  establishingClip: { primary: string; fallback: string };
}

export interface PreflightProblem {
  kind: "missing_key" | "unknown_model" | "unknown_voice" | "unreachable";
  /** Names the variable, the model slug or the voice, for the message shown to the user. */
  detail: string;
}

export interface ProviderGateway {
  readonly name: string;
  readonly llm: LlmProvider;
  readonly tts: TtsProvider;
  readonly stt: SttProvider;
  readonly image: ImageProvider;
  readonly video: VideoProvider;
  /**
   * Checks, without spending money, that a run with these models can start.
   * An empty list means it can.
   */
  preflight(models: ModelConfig): Promise<PreflightProblem[]>;
}
