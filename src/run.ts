/**
 * `runPipeline`: one run from idea to `final.mp4`, or the continuation of a
 * crashed run. Sets up the run directory and context, hands over to the
 * graph, and turns the manifest into the result the command line prints.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { modelsByRole } from "./config/models.js";
import type {
  ExitCode,
  Manifest,
  PipelineDeps,
  RunRequest,
  RunResult,
  RunStatus,
} from "./contracts/index.js";
import { EXIT, LIMITS, ManifestSchema, STAGE_NAMES } from "./contracts/index.js";
import { RunContext, type RunOptions, redactWith } from "./core/run-context.js";
import { realSleep } from "./core/services.js";
import { runGraph } from "./graph/pipeline.js";

export const RUN_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

const EXIT_BY_STATUS: Record<RunStatus, ExitCode> = {
  passed: EXIT.ok,
  failed: EXIT.gateFailed,
  invalid_input: EXIT.invalid,
  budget_exceeded: EXIT.budget,
};

export function newRunId(date: Date): string {
  const iso = date.toISOString();
  const day = iso.slice(0, 10).replaceAll("-", "");
  const time = iso.slice(11, 19).replaceAll(":", "");
  return `${day}-${time}-${randomBytes(3).toString("hex")}`;
}

function describe(manifest: Manifest, runDir: string): string {
  if (manifest.status === "passed" && manifest.final !== undefined) {
    return [
      `Video: ${join(runDir, manifest.final.path)}`,
      `Duration: ${manifest.final.durationSec.toFixed(1)} s`,
      `Cost: ${manifest.cost.totalUsd.toFixed(3)} USD`,
    ].join("\n");
  }
  const failure = manifest.failure;
  const lines = [
    `Failed: ${failure?.message ?? manifest.status}`,
    `Gate: ${failure?.gate ?? "none"} (stage ${failure?.stage ?? "unknown"})`,
    `Report: ${join(runDir, "manifest.json")}`,
  ];
  if (manifest.status === "budget_exceeded") lines.push("The cost cap stopped the run.");
  if (failure?.resumeCommand) lines.push(`Resume: ${failure.resumeCommand}`);
  return lines.join("\n");
}

/** A result for a request that names no usable run; nothing is written. */
function rejected(deps: PipelineDeps, runId: string, message: string): RunResult {
  const manifest: Manifest = ManifestSchema.parse({
    runId,
    status: "invalid_input",
    idea: "",
    line: null,
    models: modelsByRole(deps.models),
    stages: STAGE_NAMES.map((name) => ({ name, attempts: 0, durationMs: 0, gates: [] })),
    artifacts: [],
    cost: { totalUsd: 0, entries: [] },
    failure: { stage: "intake", gate: null, message, resumeCommand: null },
  });
  return {
    exitCode: EXIT.invalid,
    runId,
    runDir: join(deps.runsDir, runId),
    manifest,
    message: `Failed: ${message}`,
  };
}

export async function runPipeline(request: RunRequest, deps: PipelineDeps): Promise<RunResult> {
  const now = deps.now ?? (() => new Date());
  const secrets = deps.secrets ?? [];
  let runId: string;
  let idea: string;
  let options: RunOptions;
  let resuming: boolean;

  if (request.resumeRunId !== undefined) {
    runId = request.resumeRunId;
    const inputPath = join(deps.runsDir, runId, "input.json");
    if (!RUN_ID_PATTERN.test(runId) || !existsSync(inputPath)) {
      return rejected(
        deps,
        RUN_ID_PATTERN.test(runId) ? runId : "invalid-run-id",
        `There is no run ${redactWith(secrets, runId)} in ${deps.runsDir} to resume.`,
      );
    }
    const stored = JSON.parse(await readFile(inputPath, "utf8")) as {
      idea: string;
      options?: Partial<RunOptions>;
    };
    idea = stored.idea;
    options = {
      quality: request.quality ?? stored.options?.quality ?? "draft",
      maxCostUsd: request.maxCostUsd ?? stored.options?.maxCostUsd ?? LIMITS.defaultMaxCostUsd,
    };
    resuming = true;
  } else {
    runId = newRunId(now());
    idea = request.idea ?? "";
    options = {
      quality: request.quality ?? "draft",
      maxCostUsd: request.maxCostUsd ?? LIMITS.defaultMaxCostUsd,
    };
    resuming = false;
  }

  const runDir = join(deps.runsDir, runId);
  await mkdir(runDir, { recursive: true });
  await mkdir(deps.cacheDir, { recursive: true });
  const ctx = new RunContext({
    runId,
    runDir,
    cacheDir: deps.cacheDir,
    gateway: deps.gateway,
    models: deps.models,
    tools: { ffmpeg: deps.ffmpegPath ?? "ffmpeg", ffprobe: deps.ffprobePath ?? "ffprobe" },
    options,
    secrets,
    sleep: deps.sleep ?? realSleep,
    now,
  });
  if (!resuming) {
    await ctx.writeJson("input.json", { runId, idea, line: null, language: "en", options });
    ctx.emit({ type: "run_start", idea });
  }

  const started = performance.now();
  const manifestPath = join(runDir, "manifest.json");
  const alreadyFinished = resuming && existsSync(manifestPath);
  if (!alreadyFinished) await runGraph(ctx, resuming ? null : idea);

  const manifest = ManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  const exitCode = EXIT_BY_STATUS[manifest.status];
  if (!alreadyFinished) {
    ctx.emit({
      type: "run_end",
      status: manifest.status,
      exitCode,
      durationMs: Math.round(performance.now() - started),
    });
  }
  return { exitCode, runId, runDir, manifest, message: ctx.redact(describe(manifest, runDir)) };
}
