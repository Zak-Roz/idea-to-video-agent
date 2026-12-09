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
  /** The last word must end at least this long before the end of the raw take. */
  truncationMarginSec: 0.15,

  establishingMinSec: 3,
  establishingMaxSec: 8,
  finalMinSec: 8,
  finalMaxSec: 30,

  finalWidth: 720,
  finalHeight: 1280,
  finalFps: 30,
  aspectTolerance: 0.01,
  maxAvDiffSec: 0.1,
  targetLufs: -14,
  lufsTolerance: 1.5,
  maxTruePeakDbtp: -1,
  /** Recognized speech must lie inside the dialogue shot interval within this margin. */
  speechIntervalToleranceSec: 0.1,

  maxBlackSec: 0.5,
  maxFreezeInSpeechSec: 1.0,
  establishingDurationToleranceSec: 0.5,
  dialogueDurationSlackSec: 0.1,

  defaultMaxCostUsd: 3,

  /** An ffmpeg or ffprobe process that runs longer than this is killed. */
  toolTimeoutSec: 120,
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
