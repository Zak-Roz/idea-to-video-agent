/**
 * Scene sound (SPEC.md, section 4, v0.7): the establishing clip's own sound
 * as a quiet bed under the whole film. Decoration only: whatever goes wrong
 * here, the film is made without a bed and the run goes on.
 *
 * The bed is the clip's sound under the establishing shot and its steadiest
 * `sceneSoundLoopSec`, repeated with crossfades, under the dialogue shot. Its
 * level is taken from that steadiest stretch, so that one loud event in the
 * clip does not make the rest inaudible.
 */
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { GateResult, MediaRef, ShotClip } from "../contracts/index.js";
import { LIMITS, ProviderError } from "../contracts/index.js";
import { errorMessage } from "../core/errors.js";
import { extractAudio, levelProfile, measureLoudness, probe, runOrThrow } from "../core/media.js";
import type { RunContext } from "../core/run-context.js";
import { checkVerbatim } from "../core/verbatim.js";

export const BED_PATH = "sound/bed.wav";
const SCENE_PATH = "sound/scene.wav";
const LOOP_PATH = "sound/loop.wav";

/** Window of the level profile used to find the steadiest stretch. */
const PROFILE_WINDOW_SEC = 0.1;
/** A stretch with any window quieter than this is not sound to build a bed from. */
const AUDIBLE_DBFS = -70;

export interface SteadyStretch {
  startSec: number;
  /** Standard deviation of the window levels in the stretch, dB. */
  spreadDb: number;
}

/**
 * The stretch of `windows` consecutive levels whose levels vary least
 * (smallest standard deviation, the earliest on a tie). Stretches with a
 * window below `AUDIBLE_DBFS` are left out; null when no stretch is left.
 */
export function steadiestStretch(
  levels: readonly number[],
  windows: number,
  windowSec: number,
): SteadyStretch | null {
  let best: SteadyStretch | null = null;
  for (let start = 0; start + windows <= levels.length; start += 1) {
    const slice = levels.slice(start, start + windows);
    if (slice.some((level) => level < AUDIBLE_DBFS)) continue;
    const mean = slice.reduce((sum, level) => sum + level, 0) / windows;
    const variance = slice.reduce((sum, level) => sum + (level - mean) ** 2, 0) / windows;
    const spreadDb = Math.sqrt(variance);
    if (best === null || spreadDb < best.spreadDb - 1e-9) {
      best = { startSec: start * windowSec, spreadDb };
    }
  }
  return best;
}

export interface SceneBed {
  /** `sound/bed.wav`, or null when the film is made without a bed. */
  bed: MediaRef | null;
  artifacts: MediaRef[];
}

/**
 * Checks the establishing clip's sound and, when it can be used, writes the
 * bed for a film of `totalSec` whose dialogue shot starts at `establishingSec`.
 * Records the soft gate `sound.no_speech`.
 */
export async function makeSceneBed(
  ctx: RunContext,
  clip: ShotClip,
  establishingSec: number,
  totalSec: number,
  attempt: number,
): Promise<SceneBed> {
  const artifacts: MediaRef[] = [];
  const clipRel = clip.video.path;
  const gate = (verdict: GateResult["verdict"], details: string, evidence: string[]): void => {
    ctx.gate({
      gate: "sound.no_speech",
      stage: "assemble",
      attempt,
      hard: false,
      verdict,
      details,
      evidence,
    });
  };
  const without = (details: string, evidence: string[]): SceneBed => {
    gate("warn", `${details}; the film is made without scene sound`, evidence);
    return { bed: null, artifacts };
  };

  const info = await probe(ctx.tools, ctx.abs(clipRel));
  if (info.audio === null) return without("the establishing clip came with no sound", [clipRel]);

  await mkdir(dirname(ctx.abs(SCENE_PATH)), { recursive: true });
  await extractAudio(ctx.tools, ctx.abs(clipRel), ctx.abs(SCENE_PATH));
  artifacts.push(await ctx.media(SCENE_PATH, "ffmpeg"));
  const evidence = [clipRel, SCENE_PATH];

  // Two of three recognizers must hear nothing in it: the verbatim rule with
  // nothing as the line (SPEC.md, sections 4 and 7.1).
  let heard: string;
  try {
    const verdict = await checkVerbatim(
      ctx.services,
      "assemble",
      ctx.models,
      ctx.abs(SCENE_PATH),
      "",
    );
    heard = verdict.details;
    if (!verdict.passed)
      return without(`recognizers heard words in the scene sound (${heard})`, evidence);
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return without(`a recognizer failed on the scene sound: ${error.message}`, evidence);
  }

  try {
    const built = await buildBed(ctx, establishingSec, totalSec, artifacts);
    if (typeof built === "string") return without(built, evidence);
    gate("pass", `no words in the scene sound (${heard}); ${built.details}`, [
      ...evidence,
      LOOP_PATH,
      BED_PATH,
    ]);
    return { bed: built.bed, artifacts };
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    return without(`the bed could not be made: ${errorMessage(error)}`, evidence);
  }
}

/** Writes the loop and the bed; returns why not when the sound cannot make one. */
async function buildBed(
  ctx: RunContext,
  establishingSec: number,
  totalSec: number,
  artifacts: MediaRef[],
): Promise<{ bed: MediaRef; details: string } | string> {
  const levels = await levelProfile(ctx.tools, ctx.abs(SCENE_PATH), PROFILE_WINDOW_SEC);
  const windows = Math.round(LIMITS.sceneSoundLoopSec / PROFILE_WINDOW_SEC);
  const steady = steadiestStretch(levels, windows, PROFILE_WINDOW_SEC);
  if (steady === null) {
    return `the scene sound has no audible ${LIMITS.sceneSoundLoopSec} s stretch to loop`;
  }

  await runOrThrow(ctx.tools.ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    ctx.abs(SCENE_PATH),
    "-af",
    `atrim=start=${steady.startSec.toFixed(3)}:duration=${LIMITS.sceneSoundLoopSec},asetpts=PTS-STARTPTS`,
    "-c:a",
    "pcm_s16le",
    ctx.abs(LOOP_PATH),
  ]);
  artifacts.push(await ctx.media(LOOP_PATH, "ffmpeg"));

  // The level comes from the steadiest stretch, not from the whole clip.
  const loopLufs = (await measureLoudness(ctx.tools, ctx.abs(LOOP_PATH))).integratedLufs;
  if (!Number.isFinite(loopLufs)) return "the scene sound is too quiet to measure";

  await renderBed(ctx, establishingSec, totalSec, LIMITS.sceneSoundLufs - loopLufs);
  const bed = await ctx.media(BED_PATH, "ffmpeg");
  artifacts.push(bed);
  return {
    bed,
    details:
      `the steadiest ${LIMITS.sceneSoundLoopSec} s start at ${steady.startSec.toFixed(1)} s ` +
      `(level spread ${steady.spreadDb.toFixed(2)} dB, ${loopLufs.toFixed(1)} LUFS), ` +
      `set to ${LIMITS.sceneSoundLufs} LUFS`,
  };
}

/**
 * The bed: the clip's sound up to the cut, crossfaded into the loop, the loop
 * `sceneSoundUnderSpeechDb` lower, the whole set to its level, faded in and
 * out, exactly `totalSec` long.
 */
async function renderBed(
  ctx: RunContext,
  establishingSec: number,
  totalSec: number,
  gainDb: number,
): Promise<void> {
  const loopSec = LIMITS.sceneSoundLoopSec;
  const fade = LIMITS.sceneSoundCrossfadeSec;
  const cross = `d=${fade}:c1=qsin:c2=qsin`;
  // The loop crossfades in over the last `fade` seconds before the cut.
  const loopNeededSec = totalSec - establishingSec + fade;
  const copies = Math.max(1, Math.ceil((loopNeededSec - fade) / (loopSec - fade)));

  const filters = [
    `[0:a]aresample=48000,atrim=0:${establishingSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `apad=whole_dur=${establishingSec.toFixed(3)}[est]`,
  ];
  // Each copy of the loop is an input of its own: `asplit` into a chain of
  // `acrossfade`s ends the chain after the first copy.
  for (let i = 0; i < copies; i += 1) filters.push(`[${i + 1}:a]aresample=48000[l${i}]`);
  let chain = "[l0]";
  for (let i = 1; i < copies; i += 1) {
    filters.push(`${chain}[l${i}]acrossfade=${cross}[c${i}]`);
    chain = `[c${i}]`;
  }
  filters.push(`${chain}volume=${LIMITS.sceneSoundUnderSpeechDb}dB[loop]`);
  const fadeOutStart = Math.max(0, totalSec - LIMITS.sceneSoundFadeOutSec);
  filters.push(
    `[est][loop]acrossfade=${cross},volume=${gainDb.toFixed(2)}dB,` +
      `atrim=0:${totalSec.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `afade=t=in:d=${LIMITS.sceneSoundFadeInSec},` +
      `afade=t=out:st=${fadeOutStart.toFixed(3)}:d=${LIMITS.sceneSoundFadeOutSec}[bed]`,
  );

  await runOrThrow(ctx.tools.ffmpeg, [
    "-v",
    "error",
    "-y",
    "-i",
    ctx.abs(SCENE_PATH),
    ...Array.from({ length: copies }, () => ["-i", ctx.abs(LOOP_PATH)]).flat(),
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[bed]",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-c:a",
    "pcm_s16le",
    "-map_metadata",
    "-1",
    "-fflags",
    "+bitexact",
    "-flags:a",
    "+bitexact",
    ctx.abs(BED_PATH),
  ]);
}
