/**
 * Outcomes the pipeline handles. Each is thrown by a stage and turned into a
 * report by the graph; anything else thrown is a crash.
 */
import type { ExitCode, GateName, RunStatus, StageName } from "../contracts/index.js";
import { EXIT } from "../contracts/index.js";

export interface Outcome {
  status: Exclude<RunStatus, "passed">;
  exitCode: ExitCode;
  stage: StageName;
  gate: GateName | null;
  message: string;
  /** False when a resume cannot help, though the input was valid. Default: true. */
  resumable?: boolean;
}

/** A hard gate failed for good, or the input cannot be used. */
export class StageFailure extends Error {
  override readonly name = "StageFailure";
  readonly outcome: Outcome;

  constructor(outcome: Omit<Outcome, "status" | "exitCode"> & { invalid?: boolean }) {
    super(outcome.message);
    const invalid = outcome.invalid === true;
    this.outcome = {
      status: invalid ? "invalid_input" : "failed",
      exitCode: invalid ? EXIT.invalid : EXIT.gateFailed,
      stage: outcome.stage,
      gate: outcome.gate,
      message: outcome.message,
      ...(outcome.resumable === false ? { resumable: false } : {}),
    };
  }
}

/** The next paid call would take the spend over the cap. */
export class BudgetExceeded extends Error {
  override readonly name = "BudgetExceeded";
  readonly outcome: Outcome;

  constructor(stage: StageName, message: string) {
    super(message);
    this.outcome = { status: "budget_exceeded", exitCode: EXIT.budget, stage, gate: null, message };
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
