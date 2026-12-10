/**
 * Artifact schemas: the single source of truth for everything the pipeline
 * writes to disk (SPEC.md, section 5). Media is referenced by path and hash,
 * never embedded.
 */
import { z } from "zod";

export const STAGE_NAMES = [
  "intake",
  "script",
  "speech",
  "keyframes",
  "shots",
  "assemble",
  "final-qc",
  "report",
] as const;
export const StageNameSchema = z.enum(STAGE_NAMES);
export type StageName = z.infer<typeof StageNameSchema>;

/**
 * Every gate has a fixed name so that reports, events and tests refer to the
 * same thing. Hard gates block the run; `speech.pronunciation` and
 * `sound.no_speech` are the soft ones.
 */
export const GATE_NAMES = [
  "preflight.environment",
  "intake.input",
  "script.schema",
  "script.lint",
  "speech.text_identity",
  "speech.verbatim",
  "speech.truncation",
  "speech.length",
  "speech.pronunciation",
  "keyframe.format",
  "keyframe.judge",
  "clip.format",
  "clip.motion",
  "clip.duration",
  "clip.lip_activity",
  "final.format",
  "final.duration",
  "final.loudness",
  "final.verbatim",
  "final.speech_interval",
  /** Soft: whether the scene sound could be used under the film. */
  "sound.no_speech",
] as const;
export const GateNameSchema = z.enum(GATE_NAMES);
export type GateName = z.infer<typeof GateNameSchema>;

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "lower-case hex SHA-256");

/** The one thing no model may change (SPEC.md, section 6). */
export const LineSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  /** SHA-256 of the UTF-8 bytes of `text`. */
  sha256: Sha256Schema,
  source: z.enum(["quoted", "generated"]),
});
export type Line = z.infer<typeof LineSchema>;

export const BriefSchema = z.object({
  runId: z.string().min(1),
  idea: z.string().min(1),
  line: LineSchema.nullable(),
  language: z.literal("en"),
});
export type Brief = z.infer<typeof BriefSchema>;

export const EstablishingShotSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("establishing"),
  action: z.string().min(1),
  camera: z.string().min(1),
});
export type EstablishingShot = z.infer<typeof EstablishingShotSchema>;

export const DialogueShotSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("dialogue"),
  action: z.string().min(1),
  camera: z.string().min(1),
  emotion: z.string().min(1),
  /** The line is referenced by id only; its text never lives in the script. */
  lineId: z.string().min(1),
});
export type DialogueShot = z.infer<typeof DialogueShotSchema>;

/**
 * The kinds of voice a script can ask for. A model names the kind; the
 * pipeline picks the voice, and never one of another kind.
 */
export const VOICE_KINDS = ["female", "male"] as const;
export const VoiceKindSchema = z.enum(VOICE_KINDS);
export type VoiceKind = z.infer<typeof VoiceKindSchema>;

export const ScriptSchema = z.object({
  logline: z.string().min(1),
  character: z.object({
    description: z.string().min(1),
    /** The kind of voice the script asked for. */
    voiceKind: VoiceKindSchema,
    /** The first voice of that kind in the configuration. */
    voice: z.string().min(1),
  }),
  setting: z.string().min(1),
  style: z.string().min(1),
  shots: z.tuple([EstablishingShotSchema, DialogueShotSchema]),
});
export type Script = z.infer<typeof ScriptSchema>;

/** A media file inside the run directory. `path` is relative to that directory. */
export const MediaRefSchema = z.object({
  path: z
    .string()
    .min(1)
    .refine((value) => !value.startsWith("/") && !value.includes(".."), {
      message: "path must be relative to the run directory",
    }),
  sha256: Sha256Schema,
  bytes: z.number().int().positive(),
  /** Model slug that produced the file, or "ffmpeg" for locally derived media. */
  model: z.string().min(1),
  remoteUrl: z.string().optional(),
  remoteUrlExpiresAt: z.string().optional(),
});
export type MediaRef = z.infer<typeof MediaRefSchema>;

export const WordSchema = z.object({
  text: z.string().min(1),
  startSec: z.number().min(0),
  endSec: z.number().min(0),
});
export type Word = z.infer<typeof WordSchema>;

export const TranscriptSchema = z.object({
  model: z.string().min(1),
  text: z.string(),
  words: z.array(WordSchema),
});
export type Transcript = z.infer<typeof TranscriptSchema>;

export const SpeechTakeSchema = z.object({
  attempt: z.number().int().min(1),
  /** The take exactly as the speech model returned it. */
  audio: MediaRefSchema,
  /** Lead-in silence, the raw take, tail silence. */
  paddedAudio: MediaRefSchema,
  speechSec: z.number().positive(),
  paddedSec: z.number().positive(),
  voice: z.string().min(1),
  transcripts: z.array(TranscriptSchema),
});
export type SpeechTake = z.infer<typeof SpeechTakeSchema>;

export const KeyframeSchema = z.object({
  shotId: z.string().min(1),
  attempt: z.number().int().min(1),
  image: MediaRefSchema,
  prompt: z.string().min(1),
});
export type Keyframe = z.infer<typeof KeyframeSchema>;

export const ShotClipSchema = z.object({
  shotId: z.string().min(1),
  attempt: z.number().int().min(1),
  video: MediaRefSchema,
  durationSec: z.number().positive(),
});
export type ShotClip = z.infer<typeof ShotClipSchema>;

export const TimelineSchema = z.object({
  width: z.literal(720),
  height: z.literal(1280),
  fps: z.literal(30),
  clips: z
    .array(
      z.object({
        shotId: z.string().min(1),
        /** Path relative to the run directory. */
        src: z.string().min(1),
        startSec: z.number().min(0),
        durationSec: z.number().positive(),
      }),
    )
    .min(1),
  /**
   * The padded take, starting where the dialogue shot starts, and, when the
   * film has scene sound, `sound/bed.wav` starting at 0.
   */
  audio: z.array(z.object({ src: z.string().min(1), startSec: z.number().min(0) })),
});
export type Timeline = z.infer<typeof TimelineSchema>;

export const GateResultSchema = z.object({
  gate: GateNameSchema,
  stage: StageNameSchema,
  attempt: z.number().int().min(1),
  hard: z.boolean(),
  verdict: z.enum(["pass", "fail", "warn"]),
  details: z.string(),
  /** Paths (relative to the run directory) of the files the verdict rests on. */
  evidence: z.array(z.string()),
  /** Set for gates that judge one shot. */
  shotId: z.string().optional(),
});
export type GateResult = z.infer<typeof GateResultSchema>;

/** One entry per paid provider call. Cache hits cost nothing and add no entry. */
export const CostEntrySchema = z.object({
  stage: StageNameSchema,
  model: z.string().min(1),
  usd: z.number().min(0),
  source: z.enum(["reported", "estimated"]),
});
export type CostEntry = z.infer<typeof CostEntrySchema>;

export const RunStatusSchema = z.enum(["passed", "failed", "invalid_input", "budget_exceeded"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const ManifestSchema = z.object({
  runId: z.string().min(1),
  status: RunStatusSchema,
  idea: z.string(),
  line: LineSchema.nullable(),
  /** Role to model slug, as used in this run. */
  models: z.record(z.string(), z.string()),
  stages: z.array(
    z.object({
      name: StageNameSchema,
      attempts: z.number().int().min(0),
      durationMs: z.number().min(0),
      gates: z.array(GateResultSchema),
    }),
  ),
  artifacts: z.array(MediaRefSchema),
  cost: z.object({ totalUsd: z.number().min(0), entries: z.array(CostEntrySchema) }),
  final: z.object({ path: z.string().min(1), durationSec: z.number().positive() }).optional(),
  failure: z
    .object({
      stage: StageNameSchema,
      /** Null when no gate is involved, as with the cost cap. */
      gate: GateNameSchema.nullable(),
      message: z.string().min(1),
      /** Null when resuming cannot help, as with invalid input. */
      resumeCommand: z.string().min(1).nullable(),
    })
    .optional(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

/** Result of the final-file check (SPEC.md, section 7.5). */
export const QcReportSchema = z.object({
  passed: z.boolean(),
  gates: z.array(GateResultSchema),
  measurements: z.object({
    durationSec: z.number().nullable(),
    width: z.number().nullable(),
    height: z.number().nullable(),
    fps: z.number().nullable(),
    videoCodec: z.string().nullable(),
    pixelFormat: z.string().nullable(),
    audioCodec: z.string().nullable(),
    avDiffSec: z.number().nullable(),
    integratedLufs: z.number().nullable(),
    truePeakDbtp: z.number().nullable(),
    speechStartSec: z.number().nullable(),
    speechEndSec: z.number().nullable(),
  }),
  transcripts: z.array(TranscriptSchema),
});
export type QcReport = z.infer<typeof QcReportSchema>;

const eventBase = { ts: z.iso.datetime(), runId: z.string().min(1) };

/** One line of `events.jsonl`. */
export const RunEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventBase, type: z.literal("run_start"), idea: z.string() }),
  z.object({ ...eventBase, type: z.literal("stage_start"), stage: StageNameSchema }),
  z.object({
    ...eventBase,
    type: z.literal("stage_end"),
    stage: StageNameSchema,
    durationMs: z.number().min(0),
    ok: z.boolean(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("attempt"),
    stage: StageNameSchema,
    attempt: z.number().int().min(1),
    shotId: z.string().optional(),
  }),
  z.object({ ...eventBase, type: z.literal("gate"), result: GateResultSchema }),
  z.object({ ...eventBase, type: z.literal("cost"), entry: CostEntrySchema }),
  z.object({
    ...eventBase,
    type: z.literal("cache_hit"),
    stage: StageNameSchema,
    model: z.string().min(1),
  }),
  z.object({
    ...eventBase,
    type: z.literal("error"),
    stage: StageNameSchema.optional(),
    message: z.string().min(1),
    retryable: z.boolean(),
  }),
  z.object({
    ...eventBase,
    type: z.literal("run_end"),
    status: RunStatusSchema,
    exitCode: z.number().int().min(0).max(3),
    durationMs: z.number().min(0),
  }),
]);
export type RunEvent = z.infer<typeof RunEventSchema>;
