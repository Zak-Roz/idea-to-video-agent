/**
 * `runPipeline`: one run from idea to `final.mp4`, or the continuation of a
 * crashed run. Sets up the run directory and context, hands over to the
 * graph, and turns the manifest into the result the command line prints.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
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
import { RunContext, type RunOptions, redactWith, storedOptions } from "./core/run-context.js";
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

/**
 * Sets of attempts each stage may use: one, plus one for every earlier
 * invocation of this run that ended on a failed gate. Each such invocation
 * left a `run_end` event with status `failed` (a crash leaves none).
 */
function roundsOf(runDir: string): number {
  const eventsPath = join(runDir, "events.jsonl");
  if (!existsSync(eventsPath)) return 1;
  const failedEnds = readFileSync(eventsPath, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as { type?: string; status?: string })
    .filter((event) => event.type === "run_end" && event.status === "failed").length;
  return 1 + failedEnds;
}

export async function runPipeline(request: RunRequest, deps: PipelineDeps): Promise<RunResult> {
  const now = deps.now ?? (() => new Date());
  const secrets = deps.secrets ?? [];
  let runId: string;
  let idea: string;
  let options: RunOptions;
  /** Set when continuing a run; `previous` is its manifest if it had ended. */
  let resume: { previous: Manifest | null; stored: Record<string, unknown> } | null = null;

  if (request.resumeRunId !== undefined) {
    runId = request.resumeRunId;
    if (request.fresh === true) {
      return rejected(
        deps,
        RUN_ID_PATTERN.test(runId) ? runId : "invalid-run-id",
        "--fresh starts a new run and cannot be combined with --resume.",
      );
    }
    const runDir = join(deps.runsDir, runId);
    const inputPath = join(runDir, "input.json");
    if (!RUN_ID_PATTERN.test(runId) || !existsSync(inputPath)) {
      return rejected(
        deps,
        RUN_ID_PATTERN.test(runId) ? runId : "invalid-run-id",
        `There is no run ${redactWith(secrets, runId)} in ${deps.runsDir} to resume.`,
      );
    }
    const stored = JSON.parse(await readFile(inputPath, "utf8")) as Record<string, unknown> & {
      idea: string;
      options?: Partial<RunOptions>;
    };
    const manifestPath = join(runDir, "manifest.json");
    const previous = existsSync(manifestPath)
      ? ManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")))
      : null;
    idea = stored.idea;
    options = {
      quality: request.quality ?? stored.options?.quality ?? "draft",
      maxCostUsd: request.maxCostUsd ?? stored.options?.maxCostUsd ?? LIMITS.defaultMaxCostUsd,
      fresh: stored.options?.fresh ?? false,
      sceneSound: stored.options?.sceneSound ?? true,
      rounds: roundsOf(runDir),
    };
    resume = { previous, stored };
  } else {
    runId = newRunId(now());
    idea = request.idea ?? "";
    options = {
      quality: request.quality ?? "draft",
      maxCostUsd: request.maxCostUsd ?? LIMITS.defaultMaxCostUsd,
      fresh: request.fresh ?? false,
      sceneSound: request.sceneSound ?? true,
      rounds: 1,
    };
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

  const started = performance.now();
  const manifestPath = join(runDir, "manifest.json");
  let ran: boolean;
  if (resume === null) {
    await ctx.writeJson("input.json", {
      runId,
      idea,
      line: null,
      language: "en",
      options: storedOptions(options),
    });
    ctx.emit({ type: "run_start", idea });
    ran = await runGraph(ctx, { idea });
  } else {
    const status = resume.previous?.status;
    const rewindable = status === "failed" || status === "budget_exceeded";
    if (resume.previous !== null && !rewindable) {
      // Passed or invalid: nothing to do, the same result is reported.
      ran = false;
    } else {
      // The cap and quality given now apply to later resumes too.
      await ctx.writeJson("input.json", { ...resume.stored, options: storedOptions(options) });
      ran = await runGraph(ctx, {
        resume: true,
        rewindTo: rewindable ? (resume.previous?.failure?.stage ?? null) : null,
      });
    }
  }

  const manifest = ManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
  const exitCode = EXIT_BY_STATUS[manifest.status];
  if (ran) {
    ctx.emit({
      type: "run_end",
      status: manifest.status,
      exitCode,
      durationMs: Math.round(performance.now() - started),
    });
  }
  return { exitCode, runId, runDir, manifest, message: ctx.redact(describe(manifest, runDir)) };
}
