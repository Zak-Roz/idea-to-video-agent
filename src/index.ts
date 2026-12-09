/**
 * The public surface described by `src/contracts/api.ts`.
 */
import type { FinalQcInput, QcReport } from "./contracts/index.js";
import { directServices } from "./core/services.js";
import { finalQc } from "./stages/final-qc.js";

export { DEFAULT_MODELS } from "./config/models.js";
export {
  compareVerbatim,
  lintPronunciation,
  normalizeTranscript,
  parseIdea,
} from "./core/text.js";
export { runPipeline } from "./run.js";

/** The final-file gate of SPEC.md, section 7.5, on any file. */
export function runFinalQc(input: FinalQcInput): Promise<QcReport> {
  return finalQc({
    videoPath: input.videoPath,
    line: input.line,
    dialogue: input.dialogue,
    services: directServices(input.gateway),
    models: input.models,
    tools: { ffmpeg: input.ffmpegPath ?? "ffmpeg", ffprobe: input.ffprobePath ?? "ffprobe" },
    workDir: input.workDir,
    attempt: 1,
    evidence: [input.videoPath],
  });
}
