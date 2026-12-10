/**
 * Structured output every model call must request. Objects are strict: a field
 * that is not listed here cannot come back from a model.
 *
 * The line is protected by construction (SPEC.md, section 6): in quoted mode
 * no schema here has a field meant for line text, and in generated mode only
 * `ScriptOutputGeneratedSchema.line` does.
 */
import { z } from "zod";
import { VoiceKindSchema } from "./artifacts.js";

export const LLM_TASKS = [
  "script",
  "pronunciation_judge",
  "establishing_keyframe_judge",
  "dialogue_keyframe_judge",
  "lip_judge",
] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

const shortText = z.string().min(1).max(600);

/** Script output when the line was given in the idea. It cannot carry the line. */
export const ScriptOutputQuotedSchema = z.strictObject({
  logline: shortText,
  character: z.strictObject({
    description: shortText,
    /**
     * The kind of voice that suits the character. A model never names a
     * voice: given names to choose from, it could return one of the wrong
     * kind, or one that does not exist.
     */
    voiceKind: VoiceKindSchema,
  }),
  setting: shortText,
  style: shortText,
  establishing: z.strictObject({ action: shortText, camera: shortText }),
  dialogue: z.strictObject({ action: shortText, camera: shortText, emotion: shortText }),
});
export type ScriptOutputQuoted = z.infer<typeof ScriptOutputQuotedSchema>;

/** Script output when the model writes the line. `line` is the only place for it. */
export const ScriptOutputGeneratedSchema = ScriptOutputQuotedSchema.extend({
  line: z.string().min(1),
});
export type ScriptOutputGenerated = z.infer<typeof ScriptOutputGeneratedSchema>;

export const AnswerSchema = z.enum(["yes", "no", "unsure"]);
export type Answer = z.infer<typeof AnswerSchema>;

/** For every question below, `yes` is the good answer. */
export const EstablishingKeyframeJudgeSchema = z.strictObject({
  onePersonIsSubject: AnswerSchema,
  noRenderedText: AnswerSchema,
  matchesCharacterAndSetting: AnswerSchema,
  noAnatomicalDefects: AnswerSchema,
  notes: z.string(),
});
export type EstablishingKeyframeJudge = z.infer<typeof EstablishingKeyframeJudgeSchema>;

/** The three face questions fail on `unsure`; the others only warn. */
export const DialogueKeyframeJudgeSchema = EstablishingKeyframeJudgeSchema.extend({
  faceFullyVisible: AnswerSchema,
  faceRoughlyFrontal: AnswerSchema,
  mouthClosed: AnswerSchema,
});
export type DialogueKeyframeJudge = z.infer<typeof DialogueKeyframeJudgeSchema>;

/** `yes` is the good answer for both questions. */
export const LipJudgeSchema = z.strictObject({
  sameFaceThroughout: AnswerSchema,
  mouthShapeChanges: AnswerSchema,
  notes: z.string(),
});
export type LipJudge = z.infer<typeof LipJudgeSchema>;

/** Here `no` is the good answer: nothing was mispronounced. */
export const PronunciationJudgeSchema = z.strictObject({
  anyWordMispronounced: AnswerSchema,
  words: z.array(z.string()),
  notes: z.string(),
});
export type PronunciationJudge = z.infer<typeof PronunciationJudgeSchema>;
