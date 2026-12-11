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

/**
 * The final-file gate of SPEC.md, section 7.5, on any file.
 *
 * An inspection entry point, outside any run: there is no run directory, so no
 * artifact cache, cost cap or cost events. Its paid calls are bounded: one
 * transcription per recognizer in `models.stt`, each retried only when it
 * cannot have reached the provider. The pipeline's own final QC goes through
 * the run context, with all of those controls.
 */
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
