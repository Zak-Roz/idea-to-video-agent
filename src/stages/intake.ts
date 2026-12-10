/**
 * Stage 1, intake: the environment check and the input rules (SPEC.md,
 * sections 3 and 11). No model is called. A quoted line is created here.
 */
import type { Brief, Line, PreflightProblem } from "../contracts/index.js";
import { ProviderError } from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import { sha256 } from "../core/hash.js";
import { ffmpegVersion, runProcess } from "../core/media.js";
import { type RunContext, storedOptions } from "../core/run-context.js";
import { parseIdea } from "../core/text.js";

export const MIN_FFMPEG_MAJOR = 6;

export function makeLine(text: string, source: Line["source"]): Line {
  const hash = sha256(text);
  return { id: `line-${hash.slice(0, 12)}`, text, sha256: hash, source };
}

function describeProblem(problem: PreflightProblem): string {
  switch (problem.kind) {
    case "missing_key":
      return `The API key is missing: set ${problem.detail}.`;
    case "unknown_model":
      return `The model ${problem.detail} does not exist in the provider's catalog.`;
    case "unknown_voice":
      return `The voice ${problem.detail} is not one the speech model offers.`;
    case "unreachable":
      return `The provider could not be reached: ${problem.detail}.`;
  }
}

async function environmentProblems(ctx: RunContext): Promise<string[]> {
  const problems: string[] = [];
  const ffmpeg = await ffmpegVersion(ctx.tools.ffmpeg);
  if (!ffmpeg.ok) {
    problems.push(`${ffmpeg.reason}. Install ffmpeg ${MIN_FFMPEG_MAJOR} or newer.`);
  } else if (ffmpeg.major !== null && ffmpeg.major < MIN_FFMPEG_MAJOR) {
    problems.push(
      `ffmpeg ${ffmpeg.version} is too old; version ${MIN_FFMPEG_MAJOR} or newer is required.`,
    );
  }
  if (ffmpeg.ok) {
    const ffprobe = await runProcess(ctx.tools.ffprobe, ["-version"]);
    if (ffprobe.code !== 0) problems.push(`ffprobe was not found or did not run.`);
  }
  if (problems.length > 0) return problems;

  try {
    for (const problem of await ctx.gateway.preflight(ctx.models)) {
      problems.push(describeProblem(problem));
    }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    problems.push(`The provider could not be reached: ${error.message}.`);
  }
  return problems;
}

export interface IntakeResult {
  line: Line | null;
}

export async function intakeStage(ctx: RunContext, idea: string): Promise<IntakeResult> {
  ctx.attempt("intake", 1);

  const problems = await environmentProblems(ctx);
  ctx.gate({
    gate: "preflight.environment",
    stage: "intake",
    attempt: 1,
    hard: true,
    verdict: problems.length === 0 ? "pass" : "fail",
    details:
      problems.length === 0 ? "ffmpeg, ffprobe and every model are available" : problems.join(" "),
    evidence: [],
  });
  if (problems.length > 0) {
    throw new StageFailure({
      stage: "intake",
      gate: "preflight.environment",
      message: problems.join(" "),
      invalid: true,
    });
  }

  const parsed = parseIdea(idea);
  ctx.gate({
    gate: "intake.input",
    stage: "intake",
    attempt: 1,
    hard: true,
    verdict: parsed.ok ? "pass" : "fail",
    details: parsed.ok
      ? parsed.quotedLine === null
        ? "no quoted line: the script step writes it"
        : "one quoted line"
      : `${parsed.reason}: ${parsed.message}`,
    evidence: ["input.json"],
  });
  if (!parsed.ok) {
    throw new StageFailure({
      stage: "intake",
      gate: "intake.input",
      message: parsed.message,
      invalid: true,
    });
  }

  const line = parsed.quotedLine === null ? null : makeLine(parsed.quotedLine, "quoted");
  if (line !== null) await ctx.writeJson("line.json", line);
  const brief: Brief = { runId: ctx.runId, idea, line, language: "en" };
  await ctx.writeJson("input.json", { ...brief, options: storedOptions(ctx.options) });
  return { line };
}
