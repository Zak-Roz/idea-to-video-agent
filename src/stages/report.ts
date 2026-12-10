/**
 * Stage 8, report (SPEC.md, sections 5 and 9). The manifest is a fold over
 * `events.jsonl`, so gates, attempts and costs from every part of the run,
 * including the part before a crash, are reported exactly once.
 */

import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { modelsByRole } from "../config/models.js";
import type { Line, Manifest, MediaRef, RunEvent } from "../contracts/index.js";
import { ManifestSchema, STAGE_NAMES } from "../contracts/index.js";
import type { Outcome } from "../core/errors.js";
import { sha256File } from "../core/hash.js";
import type { RunContext } from "../core/run-context.js";

/**
 * Every media file of the run, from the graph state and from the run's media
 * ledger, which also holds files written by a stage that then failed. Each
 * file is described as it is on disk now; a path that no longer exists is left out.
 */
async function mediaOfRun(ctx: RunContext, fromState: readonly MediaRef[]): Promise<MediaRef[]> {
  const byPath = new Map<string, MediaRef>();
  for (const artifact of [...fromState, ...ctx.readArtifacts()]) {
    byPath.delete(artifact.path);
    byPath.set(artifact.path, artifact);
  }
  const out: MediaRef[] = [];
  for (const artifact of byPath.values()) {
    const path = ctx.abs(artifact.path);
    if (!existsSync(path)) continue;
    const { size } = await stat(path);
    out.push({ ...artifact, sha256: await sha256File(path), bytes: size });
  }
  return out;
}

/**
 * The command that continues a run. After the cost cap the same cap would stop
 * it again before any call, so the command names a higher one (twice the old).
 */
export function resumeCommand(runId: string, raiseCapFromUsd?: number): string {
  const base = `npm run generate -- --resume ${runId}`;
  if (raiseCapFromUsd === undefined) return base;
  return `${base} --max-cost ${Math.max(0.01, 2 * raiseCapFromUsd).toFixed(2)}`;
}

export function manifestFromEvents(
  events: readonly RunEvent[],
  args: {
    runId: string;
    idea: string;
    line: Line | null;
    models: Record<string, string>;
    artifacts: readonly MediaRef[];
    outcome: Outcome | null;
    final?: { path: string; durationSec: number };
    /** The cap the run stopped at, for the resume command after `budget_exceeded`. */
    maxCostUsd?: number;
  },
): Manifest {
  const stages = STAGE_NAMES.map((name) => ({
    name,
    attempts: events.filter((e) => e.type === "attempt" && e.stage === name).length,
    durationMs: events.reduce(
      (sum, e) => (e.type === "stage_end" && e.stage === name ? sum + e.durationMs : sum),
      0,
    ),
    gates: events.flatMap((e) => (e.type === "gate" && e.result.stage === name ? [e.result] : [])),
  }));
  const entries = events.flatMap((e) => (e.type === "cost" ? [e.entry] : []));
  const totalUsd = Math.round(entries.reduce((sum, e) => sum + e.usd, 0) * 1e6) / 1e6;

  // One entry per file; a file written again (a rebuilt final.mp4) keeps its last description.
  const byPath = new Map<string, MediaRef>();
  for (const artifact of args.artifacts) byPath.set(artifact.path, artifact);

  const manifest: Manifest = {
    runId: args.runId,
    status: args.outcome?.status ?? "passed",
    idea: args.idea,
    line: args.line,
    models: args.models,
    stages,
    artifacts: [...byPath.values()],
    cost: { totalUsd, entries },
  };
  if (args.outcome === null) {
    if (args.final !== undefined) manifest.final = args.final;
  } else {
    manifest.failure = {
      stage: args.outcome.stage,
      gate: args.outcome.gate,
      message: args.outcome.message,
      resumeCommand:
        args.outcome.status === "invalid_input" || args.outcome.resumable === false
          ? null
          : resumeCommand(
              args.runId,
              args.outcome.status === "budget_exceeded" ? args.maxCostUsd : undefined,
            ),
    };
  }
  return ManifestSchema.parse(manifest);
}

export async function reportStage(
  ctx: RunContext,
  args: {
    idea: string;
    line: Line | null;
    artifacts: readonly MediaRef[];
    outcome: Outcome | null;
    final?: { path: string; durationSec: number };
  },
): Promise<Manifest> {
  const started = performance.now();
  ctx.emit({ type: "stage_start", stage: "report" });
  ctx.attempt("report", 1);
  ctx.emit({
    type: "stage_end",
    stage: "report",
    durationMs: Math.round(performance.now() - started),
    ok: true,
  });
  const manifest = manifestFromEvents(ctx.readEvents(), {
    runId: ctx.runId,
    models: modelsByRole(ctx.models),
    maxCostUsd: ctx.options.maxCostUsd,
    ...args,
    artifacts: await mediaOfRun(ctx, args.artifacts),
  });
  await ctx.writeJson("manifest.json", manifest);
  return manifest;
}
