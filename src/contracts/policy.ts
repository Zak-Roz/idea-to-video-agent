/**
 * Numbers and names fixed by SPEC.md. Tests and implementation read them from
 * here so that neither side carries its own copy.
 */

export const EXIT = {
  /** Video produced and every hard gate passed. */
  ok: 0,
  /** A hard gate still failed after all retries and fallbacks. */
  gateFailed: 1,
  /** Invalid input or environment. */
  invalid: 2,
  /** The cost cap would be exceeded. */
  budget: 3,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const LIMITS = {
  ideaMaxChars: 600,
  lineMinWords: 1,
  lineMaxWords: 45,
  generatedLineMinWords: 6,
  generatedLineMaxWords: 20,

  /** Silence added before and after the raw take to build the padded take. */
  leadInSec: 0.3,
  tailSec: 0.5,
  /** A padded take longer than this cannot fit in the final file: exit 2. */
  maxPaddedSec: 26,
  /**
   * A take that was cut off ends loud. The last `truncationWindowSec` of the
   * raw take must be at least `truncationMinDropDb` quieter (RMS) than the
   * take as a whole. Measured on nine real takes on 2026-12-10: complete
   * takes dropped 11 to 74 dB, takes cut inside a word less than 8 dB.
   */
  truncationWindowSec: 0.06,
  truncationMinDropDb: 9,

  establishingMinSec: 3,
  establishingMaxSec: 8,
  finalMinSec: 8,
  finalMaxSec: 30,

  finalWidth: 720,
  finalHeight: 1280,
  finalFps: 30,
  /**
   * How far a keyframe or a clip may be from 9:16. Real models round sizes
   * (400 x 736, 768 x 1376, 1072 x 1920); the final file is exact.
   */
  aspectTolerance: 0.05,
  maxAvDiffSec: 0.1,
  targetLufs: -14,
  lufsTolerance: 1.5,
  maxTruePeakDbtp: -1,
  /** Recognized speech must lie inside the dialogue shot interval within this margin. */
  speechIntervalToleranceSec: 0.1,

  maxBlackSec: 0.5,
  maxFreezeInSpeechSec: 1.0,
  establishingDurationToleranceSec: 0.5,
  /**
   * A talking model trims the quiet end of the audio it is given: the clip may
   * be this much shorter than the raw take.
   */
  dialogueDurationSlackSec: 0.25,

  defaultMaxCostUsd: 3,

  /** An ffmpeg or ffprobe process that runs longer than this is killed. */
  toolTimeoutSec: 120,

  /** A take's link counts as run out this long before it really does. */
  linkSafetyMarginSec: 900,

  /**
   * Scene sound (SPEC.md, section 4). The bed is this loud under the
   * establishing shot and `sceneSoundUnderSpeechDb` lower under the dialogue
   * shot, where it is the steadiest `sceneSoundLoopSec` of the clip's sound,
   * repeated with crossfades of `sceneSoundCrossfadeSec`.
   */
  sceneSoundLufs: -35,
  sceneSoundUnderSpeechDb: -3.5,
  sceneSoundLoopSec: 1.5,
  sceneSoundCrossfadeSec: 0.3,
  sceneSoundFadeInSec: 0.5,
  sceneSoundFadeOutSec: 0.8,
} as const;

export const ATTEMPTS = {
  script: 3,
  speech: 3,
  keyframesPerShot: 3,
  clipPrimary: 2,
  clipFallback: 1,
  assemble: 2,
  /**
   * How often one artifact is put to a judge to get one verdict, when the
   * call fails or the answer does not match its schema.
   */
  judgeAsks: 3,
  /** Retries of one call after a transport error. They are not attempts. */
  transportRetries: 3,
} as const;
