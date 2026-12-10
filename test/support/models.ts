import type { ModelConfig } from "../../src/contracts/index.js";

/**
 * Model slugs for the offline tests. They mirror SPEC.md, section 11, but the
 * tests only need them to be distinct: the fakes key their behaviour on them.
 */
export const TEST_MODELS: ModelConfig = {
  script: "anthropic/claude-sonnet-5.5",
  judge: "google/gemini-3.5-flash",
  speech: "elevenlabs/eleven-v3",
  voices: {
    female: ["voice-female-first", "voice-female-second"],
    male: ["voice-male-first", "voice-male-second"],
  },
  recognizers: ["elevenlabs/scribe-v2", "openai/whisper-large-v3"],
  recognizerTieBreak: "assemblyai/universal-3-6-pro",
  keyframes: "google/gemini-nano-banana-2.1",
  dialogueClip: { primary: "heygen/avatar-iv", fallback: "heygen/heygen-avatar-6-turbo" },
  establishingClip: {
    primary: "x-ai/grok-imagine-video-1.5-lite",
    fallback: "alibaba/wan-3.0",
  },
};
