/**
 * Stage 7 inside a run: the final-file gate on `final.mp4`, with every gate
 * recorded, `qc.json` written, and a failure handed back for one rebuild.
 */
import { existsSync } from "node:fs";
import type { Line, MediaRef, Timeline } from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import type { RunContext } from "../core/run-context.js";
import { finalQc } from "./final-qc.js";

export interface FinalQcStageResult {
  passed: boolean;
  final: { path: string; durationSec: number };
  artifacts: MediaRef[];
}

export async function finalQcStage(
  ctx: RunContext,
  line: Line,
  timeline: Timeline,
  attempt: number,
  maxAttempts: number,
): Promise<FinalQcStageResult> {
  ctx.attempt("final-qc", attempt);
  const dialogue = timeline.clips[timeline.clips.length - 1];
  if (dialogue === undefined) throw new Error("The timeline has no clips");

  const report = await finalQc({
    videoPath: ctx.abs("final.mp4"),
    line,
    dialogue: { startSec: dialogue.startSec, endSec: dialogue.startSec + dialogue.durationSec },
    services: ctx.services,
    models: ctx.models,
    tools: ctx.tools,
    workDir: ctx.abs("qc"),
    attempt,
    evidence: ["final.mp4", "qc.json"],
  });
  for (const gate of report.gates) ctx.gate(gate);
  await ctx.writeJson("qc.json", report);
  const trackRel = `qc/final-audio-${attempt}.wav`;
  const artifacts = existsSync(ctx.abs(trackRel)) ? [await ctx.media(trackRel, "ffmpeg")] : [];

  const durationSec = report.measurements.durationSec ?? 0;
  if (report.passed) {
    return { passed: true, final: { path: "final.mp4", durationSec }, artifacts };
  }
  const failed = report.gates.find((gate) => gate.verdict === "fail");
  if (attempt < maxAttempts) {
    return { passed: false, final: { path: "final.mp4", durationSec }, artifacts };
  }
  throw new StageFailure({
    stage: "final-qc",
    gate: failed?.gate ?? null,
    message: `The final file failed ${failed?.gate ?? "its checks"} after ${maxAttempts} builds: ${failed?.details ?? ""}`,
  });
}
