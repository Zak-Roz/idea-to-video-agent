/**
 * Asking a judge for a verdict (SPEC.md, section 7.6). A call that fails with
 * a `ProviderError`, or an answer outside the schema, says nothing about the
 * artifact, so the same artifact is put to the judge again, at most
 * `ATTEMPTS.judgeAsks` times. Off-schema answers are never cached (see
 * `RunContext.llm`), so every ask is a new call.
 */
import type { z } from "zod";
import type { LlmRequest, StageName } from "../contracts/index.js";
import { ATTEMPTS, ProviderError } from "../contracts/index.js";
import type { RunContext } from "./run-context.js";

export type JudgeOutcome<T> =
  | { verdict: true; answer: T }
  /** No verdict after the last ask; `problem` says why, for the gate details. */
  | { verdict: false; problem: string };

export async function askJudge<T>(
  ctx: RunContext,
  stage: StageName,
  request: Omit<LlmRequest, "schema">,
  schema: z.ZodType<T>,
  attempt: number,
): Promise<JudgeOutcome<T>> {
  const problems: string[] = [];
  for (let ask = 1; ask <= ATTEMPTS.judgeAsks; ask += 1) {
    let raw: unknown;
    try {
      raw = await ctx.services.llm(stage, { ...request, schema }, attempt);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      problems.push(`ask ${ask}: the call failed (${error.kind})`);
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (parsed.success) return { verdict: true, answer: parsed.data };
    problems.push(`ask ${ask}: the answer did not match its schema`);
    ctx.emit({
      type: "error",
      stage,
      message: `${request.model}: ${request.task} answered outside its schema`,
      retryable: ask < ATTEMPTS.judgeAsks,
    });
  }
  return {
    verdict: false,
    problem: `the judge gave no verdict in ${ATTEMPTS.judgeAsks} asks (${problems.join("; ")})`,
  };
}
