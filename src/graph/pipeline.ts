/**
 * LangGraph wiring (SPEC.md, sections 4, 8, 9 and 12): one node per stage,
 * conditional edges that send a handled failure to the report and a failed
 * final check back to assembly, and a SQLite checkpointer keyed by run id so
 * that a crashed run continues where it stopped.
 *
 * The graph is built per run, with the run context closed over, so nothing
 * but plain artifact data ever reaches a checkpoint.
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type {
  Keyframe,
  Line,
  MediaRef,
  Script,
  ShotClip,
  SpeechTake,
  StageName,
  Timeline,
} from "../contracts/index.js";
import { ATTEMPTS, ProviderError } from "../contracts/index.js";
import { BudgetExceeded, type Outcome, StageFailure } from "../core/errors.js";
import type { RunContext } from "../core/run-context.js";
import { assembleStage } from "../stages/assemble.js";
import { finalQcStage } from "../stages/final-qc-stage.js";
import { intakeStage } from "../stages/intake.js";
import { keyframesStage } from "../stages/keyframes.js";
import { reportStage } from "../stages/report.js";
import { scriptStage } from "../stages/script.js";
import { shotsStage } from "../stages/shots.js";
import { speechStage } from "../stages/speech.js";

const last = <T>() =>
  Annotation<T>({ reducer: (_old: T, next: T) => next, default: () => null as T });

export const PipelineState = Annotation.Root({
  idea: Annotation<string>(),
  line: last<Line | null>(),
  script: last<Script | null>(),
  take: last<SpeechTake | null>(),
  keyframes: last<Record<string, Keyframe> | null>(),
  clips: last<Record<string, ShotClip> | null>(),
  timeline: last<Timeline | null>(),
  /** Attempt counter shared by assemble and final-qc, which retry together. */
  assembleAttempt: Annotation<number>({ reducer: (_o, n) => n, default: () => 1 }),
  qcPassed: Annotation<boolean>({ reducer: (_o, n) => n, default: () => false }),
  final: last<{ path: string; durationSec: number } | null>(),
  outcome: last<Outcome | null>(),
  /** Every media file written, in order; the report keeps the last entry per path. */
  artifacts: Annotation<MediaRef[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
});

export type State = typeof PipelineState.State;
type Update = typeof PipelineState.Update;

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Pipeline state has no ${what}`);
  return value;
}

/** Runs one stage, turning the outcomes the pipeline handles into state. */
function stageNode(
  ctx: RunContext,
  stage: StageName,
  run: (state: State) => Promise<Update>,
): (state: State) => Promise<Update> {
  return async (state) => {
    const started = performance.now();
    ctx.emit({ type: "stage_start", stage });
    const end = (ok: boolean): void => {
      ctx.emit({
        type: "stage_end",
        stage,
        durationMs: Math.round(performance.now() - started),
        ok,
      });
    };
    try {
      const update = await run(state);
      end(true);
      return update;
    } catch (error) {
      let outcome: Outcome | null = null;
      if (error instanceof StageFailure || error instanceof BudgetExceeded) {
        outcome = error.outcome;
      } else if (error instanceof ProviderError) {
        outcome = {
          status: "failed",
          exitCode: 1,
          stage,
          gate: null,
          message: `The provider failed: ${error.message}`,
        };
      }
      end(false);
      if (outcome === null) {
        // A crash: recorded, then passed on unchanged so that --resume can continue.
        ctx.emit({
          type: "error",
          stage,
          message: error instanceof Error ? error.message || error.name : String(error),
          retryable: false,
        });
        throw error;
      }
      return { outcome: { ...outcome, message: ctx.redact(outcome.message) } };
    }
  };
}

function build(ctx: RunContext, saver: SqliteSaver) {
  const next =
    (target: string) =>
    (state: State): string =>
      state.outcome === null ? target : "report";

  return new StateGraph(PipelineState)
    .addNode(
      "intake",
      stageNode(ctx, "intake", async (s) => ({ line: (await intakeStage(ctx, s.idea)).line })),
    )
    .addNode(
      "writeScript",
      stageNode(ctx, "script", async (s) => {
        const result = await scriptStage(ctx, s.idea, s.line);
        return { script: result.script, line: result.line };
      }),
    )
    .addNode(
      "speech",
      stageNode(ctx, "speech", async (s) => {
        const result = await speechStage(ctx, need(s.line, "line"), need(s.script, "script"));
        return { take: result.take, artifacts: result.artifacts };
      }),
    )
    .addNode(
      "makeKeyframes",
      stageNode(ctx, "keyframes", async (s) => {
        const result = await keyframesStage(ctx, need(s.script, "script"));
        return { keyframes: result.keyframes, artifacts: result.artifacts };
      }),
    )
    .addNode(
      "shots",
      stageNode(ctx, "shots", async (s) => {
        const result = await shotsStage(
          ctx,
          need(s.script, "script"),
          need(s.take, "take"),
          need(s.keyframes, "keyframes"),
        );
        return { clips: result.clips, artifacts: result.artifacts };
      }),
    )
    .addNode(
      "assemble",
      stageNode(ctx, "assemble", async (s) => {
        const result = await assembleStage(
          ctx,
          need(s.script, "script"),
          need(s.clips, "clips"),
          need(s.take, "take"),
          s.assembleAttempt,
        );
        return { timeline: result.timeline, artifacts: [result.final] };
      }),
    )
    .addNode(
      "finalQc",
      stageNode(ctx, "final-qc", async (s) => {
        const result = await finalQcStage(
          ctx,
          need(s.line, "line"),
          need(s.timeline, "timeline"),
          s.assembleAttempt,
          ATTEMPTS.assemble,
        );
        if (result.passed) {
          return { qcPassed: true, final: result.final, artifacts: result.artifacts };
        }
        return { assembleAttempt: s.assembleAttempt + 1, artifacts: result.artifacts };
      }),
    )
    .addNode("report", async (s) => {
      await reportStage(ctx, {
        idea: s.idea,
        line: s.line,
        artifacts: s.artifacts,
        outcome: s.outcome,
        ...(s.final === null ? {} : { final: s.final }),
      });
      return {};
    })
    .addEdge(START, "intake")
    .addConditionalEdges("intake", next("writeScript"), ["writeScript", "report"])
    .addConditionalEdges("writeScript", next("speech"), ["speech", "report"])
    .addConditionalEdges("speech", next("makeKeyframes"), ["makeKeyframes", "report"])
    .addConditionalEdges("makeKeyframes", next("shots"), ["shots", "report"])
    .addConditionalEdges("shots", next("assemble"), ["assemble", "report"])
    .addConditionalEdges("assemble", next("finalQc"), ["finalQc", "report"])
    .addConditionalEdges(
      "finalQc",
      (s: State) => (s.outcome !== null || s.qcPassed ? "report" : "assemble"),
      ["assemble", "report"],
    )
    .addEdge("report", END)
    .compile({ checkpointer: saver });
}

/**
 * Runs the graph for `ctx.runId`. With an idea it starts a new run; with
 * `null` it continues from the last checkpoint. Returns the final state.
 */
export async function runGraph(ctx: RunContext, idea: string | null): Promise<State> {
  const saver = SqliteSaver.fromConnString(ctx.abs("checkpoints.sqlite"));
  try {
    const graph = build(ctx, saver);
    const config = { configurable: { thread_id: ctx.runId }, recursionLimit: 50 };
    if (idea === null) {
      const snapshot = await graph.getState(config);
      if (snapshot.next.length === 0) return snapshot.values as State;
      return (await graph.invoke(null, config)) as State;
    }
    return (await graph.invoke({ idea }, config)) as State;
  } finally {
    saver.db.close();
  }
}
