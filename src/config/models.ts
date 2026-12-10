/**
 * Model slugs by role: the single place they live (SPEC.md, section 11).
 * Voices are named as the speech model's catalog entry names them (SPEC.md, section 11).
 */
import type { ModelConfig } from "../contracts/index.js";

export const DEFAULT_MODELS: ModelConfig = {
  script: "anthropic/claude-sonnet-5.5",
  judge: "google/gemini-3.5-flash",
  speech: "elevenlabs/eleven-v3",
  voices: ["sarah", "george"],
  recognizers: ["elevenlabs/scribe-v2", "openai/whisper-large-v3"],
  recognizerTieBreak: "assemblyai/universal-3-6-pro",
  keyframes: "google/gemini-nano-banana-2.1",
  dialogueClip: { primary: "heygen/avatar-iv", fallback: "heygen/heygen-avatar-6-turbo" },
  establishingClip: { primary: "x-ai/grok-imagine-video-1.5-lite", fallback: "alibaba/wan-3.0" },
};

/** Role name to slug, as recorded in the manifest. */
export function modelsByRole(models: ModelConfig): Record<string, string> {
  return {
    script: models.script,
    judge: models.judge,
    speech: models.speech,
    voices: models.voices.join(", "),
    recognizerA: models.recognizers[0],
    recognizerB: models.recognizers[1],
    recognizerTieBreak: models.recognizerTieBreak,
    keyframes: models.keyframes,
    dialogueClip: models.dialogueClip.primary,
    dialogueClipFallback: models.dialogueClip.fallback,
    establishingClip: models.establishingClip.primary,
    establishingClipFallback: models.establishingClip.fallback,
  };
}
