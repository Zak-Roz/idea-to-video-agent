/**
 * What the public catalogs say about a model, turned into decisions: which
 * resolution to ask a video model for, what a call is estimated to cost, and
 * which voices a speech model offers (SPEC.md, sections 10 and 11).
 *
 * Pure functions over plain data, so that they can be tested without a network.
 */
import type { LlmTask, VideoRequest } from "../../contracts/index.js";

/** Video resolutions in the order of the API's enum, lowest first. */
export const RESOLUTION_ORDER = [
  "360p",
  "480p",
  "720p",
  "768p",
  "1080p",
  "1K",
  "2K",
  "4K",
] as const;

/** What the gateway keeps of a video model's catalog entry. */
export interface VideoModelEntry {
  id: string;
  supportedResolutions: readonly string[] | null;
  supportedAspectRatios: readonly string[] | null;
  /** `pricing_skus`: key names differ from model to model, values are strings. */
  pricingSkus: Readonly<Record<string, string>> | null;
}

function rank(resolution: string): number {
  const index = (RESOLUTION_ORDER as readonly string[]).indexOf(resolution);
  return index === -1 ? Number.POSITIVE_INFINITY : index;
}

/**
 * `draft`: the lowest resolution the model offers. `final`: 720p, or the
 * lowest one it offers above 720p. Undefined when the catalog lists none: the
 * request then leaves the resolution to the model.
 */
export function pickResolution(
  offered: readonly string[] | null,
  quality: VideoRequest["quality"],
): string | undefined {
  const known = (offered ?? []).filter((r) => Number.isFinite(rank(r)));
  const sorted = [...known].sort((a, b) => rank(a) - rank(b));
  if (quality === "draft") return sorted[0];
  const floor = rank("720p");
  return sorted.find((r) => rank(r) >= floor) ?? sorted.at(-1);
}

/**
 * Prices seen on 2026-12-10 (SPEC.md, section 11), for calls whose catalog
 * entry has no price list. Where the table gives a range, the top of it.
 */
export const FALLBACK_USD = {
  script: 0.009,
  judge: 0.008,
  speechPer1000Chars: 0.08,
  recognizer: 0.001,
  keyframe: 0.042,
  talkingPerSec: 0.05,
  silentPerSec: 0.05,
  silentPerInputImage: 0.01,
} as const;

export function llmEstimateUsd(task: LlmTask): number {
  return task === "script" ? FALLBACK_USD.script : FALLBACK_USD.judge;
}

export function speechEstimateUsd(text: string): number {
  return (Math.max(1, text.length) / 1000) * FALLBACK_USD.speechPer1000Chars;
}

function skuUsd(key: string, value: string): number | null {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return key.toLowerCase().startsWith("cents") ? amount / 100 : amount;
}

/**
 * A video call's estimate from the model's `pricing_skus`, or null when they
 * do not price it. Seen key names: `duration_seconds`,
 * `duration_seconds_480p`, `duration_seconds_2k`,
 * `cents_per_video_output_second_480p`, `cents_per_image_input`. A per-second
 * key that names the chosen resolution wins; otherwise one that names no
 * resolution; the highest such price is taken, so the estimate errs high.
 */
export function videoEstimateFromSkus(
  skus: Readonly<Record<string, string>> | null,
  resolution: string | undefined,
  durationSec: number,
  inputImages: number,
): number | null {
  if (skus === null) return null;
  const entries = Object.entries(skus).map(([key, value]) => ({
    key: key.toLowerCase(),
    usd: skuUsd(key, value),
  }));
  const perSecond = entries.filter((e) => /second/.test(e.key) && !/image/.test(e.key));
  const names = (key: string, r: string) => new RegExp(`(^|_)${r.toLowerCase()}($|_)`).test(key);
  const namesAny = (key: string) => RESOLUTION_ORDER.some((r) => names(key, r));
  const matching =
    resolution === undefined ? [] : perSecond.filter((e) => names(e.key, resolution));
  const candidates = matching.length > 0 ? matching : perSecond.filter((e) => !namesAny(e.key));
  const rates = candidates.flatMap((e) => (e.usd === null ? [] : [e.usd]));
  if (rates.length === 0) return null;
  const imageRates = entries
    .filter((e) => /image_input|input_image/.test(e.key))
    .flatMap((e) => (e.usd === null ? [] : [e.usd]));
  const perImage = imageRates.length > 0 ? Math.max(...imageRates) : 0;
  return Math.max(...rates) * durationSec + perImage * inputImages;
}

/** The fallback estimate of SPEC.md, section 11, for a video model with no price list. */
export function videoFallbackUsd(request: VideoRequest): number {
  return request.kind === "audio_driven"
    ? FALLBACK_USD.talkingPerSec * request.durationSec
    : FALLBACK_USD.silentPerSec * request.durationSec + FALLBACK_USD.silentPerInputImage;
}

/** The voices a speech model's catalog entry lists, or null when it lists none. */
export function catalogVoices(entry: {
  outputModalities?: ReadonlyArray<{
    supportedParameters?: { voice?: { type: string; values?: readonly string[] | undefined } };
  }>;
}): Set<string> | null {
  const voices = new Set<string>();
  let listed = false;
  for (const modality of entry.outputModalities ?? []) {
    const voice = modality.supportedParameters?.voice;
    if (voice?.type === "enum" && voice.values !== undefined) {
      listed = true;
      for (const value of voice.values) voices.add(value);
    }
  }
  return listed ? voices : null;
}
