/**
 * How stages reach the providers. In a run every call goes through the run
 * context (cache, cost cap, events); `directServices` is the bare version used
 * by `runFinalQc` on its own.
 */
import type {
  ImageRequest,
  ImageResponse,
  LlmRequest,
  ProviderGateway,
  StageName,
  SttRequest,
  SttResponse,
  TtsRequest,
  TtsResponse,
  VideoRequest,
  VideoResponse,
} from "../contracts/index.js";
import { ATTEMPTS, ProviderError } from "../contracts/index.js";

export interface Services {
  /** Returns the parsed JSON object; the caller validates it. */
  llm(stage: StageName, request: LlmRequest, attempt: number): Promise<unknown>;
  tts(stage: StageName, request: TtsRequest): Promise<TtsResponse>;
  stt(stage: StageName, request: SttRequest): Promise<SttResponse>;
  image(stage: StageName, request: ImageRequest): Promise<ImageResponse>;
  video(stage: StageName, request: VideoRequest): Promise<VideoResponse>;
}

export type Sleep = (ms: number) => Promise<void>;

export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Exponential backoff with jitter; `Retry-After` wins when it asks for longer. */
export function backoffMs(retry: number, retryAfterSec: number | undefined): number {
  const base = 1000 * 2 ** retry + Math.floor(Math.random() * 250);
  return retryAfterSec === undefined ? base : Math.max(base, retryAfterSec * 1000);
}

/**
 * Runs one provider call, retrying transport errors up to
 * `ATTEMPTS.transportRetries` times. `beforeTry` runs before every try (the
 * cost cap check); `onError` sees every `ProviderError`.
 */
export async function withTransportRetries<T>(
  call: () => Promise<T>,
  options: {
    sleep: Sleep;
    beforeTry?: () => void;
    onError?: (error: ProviderError, willRetry: boolean) => void;
  },
): Promise<T> {
  for (let retry = 0; ; retry += 1) {
    options.beforeTry?.();
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const willRetry = error.kind === "transport" && retry < ATTEMPTS.transportRetries;
      options.onError?.(error, willRetry);
      if (!willRetry) throw error;
      await options.sleep(backoffMs(retry, error.retryAfterSec));
    }
  }
}

export function directServices(gateway: ProviderGateway, sleep: Sleep = realSleep): Services {
  const retry = <T>(call: () => Promise<T>): Promise<T> => withTransportRetries(call, { sleep });
  return {
    llm: async (_stage, request) => (await retry(() => gateway.llm.generateObject(request))).object,
    tts: (_stage, request) => retry(() => gateway.tts.synthesize(request)),
    stt: (_stage, request) => retry(() => gateway.stt.transcribe(request)),
    image: (_stage, request) => retry(() => gateway.image.generate(request)),
    video: (_stage, request) => retry(() => gateway.video.generate(request)),
  };
}
