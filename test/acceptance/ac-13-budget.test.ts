/**
 * AC-13. Exceeding the cost cap stops the run before the call with exit 3 and
 * status `budget_exceeded`. SPEC.md, section 10.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import type { FakeWorld } from "../fakes/world.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { fileExists, readManifest, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();
const EPSILON = 1e-9;

/** No call was started that could have taken the spend over the cap. */
function expectNeverOverCap(world: FakeWorld, capUsd: number): void {
  let spent = 0;
  for (const call of world.calls) {
    expect(
      spent + call.estimateUsd,
      `call ${call.seq} (${call.capability} ${call.model}) was started with ${spent.toFixed(3)} USD spent`,
    ).toBeLessThanOrEqual(capUsd + EPSILON);
    spent += call.costUsd;
  }
}

describe("AC-13 cost cap", () => {
  it("stops before the first call that would take the spend over the cap", async () => {
    // A full run in the fake world costs about half a dollar; the clips are the
    // expensive part and come last.
    const capUsd = 0.2;
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA, maxCostUsd: capUsd });

    expect(result.exitCode).toBe(EXIT.budget);
    expect(result.manifest.status).toBe("budget_exceeded");
    expect(result.manifest.failure?.gate).toBeNull();
    expect(result.message).toMatch(/cost|budget|cap/i);

    expect(test.world.calls.length).toBeGreaterThan(0);
    expectNeverOverCap(test.world, capUsd);
    expect(result.manifest.cost.totalUsd).toBeLessThanOrEqual(capUsd + EPSILON);
    expect(result.manifest.cost.totalUsd).toBeCloseTo(test.world.totalCostUsd(), 6);

    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
    expect((await readManifest(result.runDir)).status).toBe("budget_exceeded");
  });

  it("makes no call at all when the cap is zero", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA, maxCostUsd: 0 });
    expect(result.exitCode).toBe(EXIT.budget);
    expect(test.world.calls).toEqual([]);
    expect(result.manifest.cost.totalUsd).toBe(0);
  });

  it("finishes when the cap is above what the run costs", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA, maxCostUsd: 1 });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expectNeverOverCap(test.world, 1);
    expect(result.manifest.cost.totalUsd).toBeLessThanOrEqual(1);
  });
});
