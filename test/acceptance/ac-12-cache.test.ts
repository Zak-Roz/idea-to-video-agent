/**
 * AC-12. A second identical run makes no paid calls. SPEC.md, section 9: every
 * paid call goes through the content-addressed artifact cache.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import { ideaWithLine, QUOTED_IDEA } from "../support/ideas.js";
import { probe } from "../support/media.js";
import { fileExists, readEvents, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

describe("AC-12 artifact cache", () => {
  it("serves a second identical run from the cache, and pays for a different one", async () => {
    const test = await startTestRun(sandbox);

    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    const paidCalls = test.world.calls.length;
    expect(paidCalls).toBeGreaterThan(0);
    expect(first.manifest.cost.totalUsd).toBeCloseTo(test.world.totalCostUsd(), 6);

    const second = await test.run({ idea: QUOTED_IDEA });
    expect(second.exitCode, second.message).toBe(EXIT.ok);
    expect(second.runId).not.toBe(first.runId);
    expect(test.world.calls.length).toBe(paidCalls);
    expect(second.manifest.cost.totalUsd).toBe(0);
    expect(second.manifest.cost.entries).toEqual([]);

    // The second run is a complete run of its own, not a pointer to the first.
    const finalPath = join(second.runDir, "final.mp4");
    expect(await fileExists(finalPath)).toBe(true);
    expect((await probe(finalPath)).durationSec).toBeCloseTo(
      first.manifest.final?.durationSec ?? 0,
      1,
    );
    const events = await readEvents(second.runDir);
    expect(events.filter((event) => event.type === "cache_hit").length).toBeGreaterThan(0);
    expect(events.filter((event) => event.type === "cost")).toEqual([]);

    // The cache is keyed by content: another line is new work.
    const third = await test.run({ idea: ideaWithLine("Bring the boat in before dark") });
    expect(third.exitCode, third.message).toBe(EXIT.ok);
    expect(test.world.calls.length).toBeGreaterThan(paidCalls);
    expect(third.manifest.cost.totalUsd).toBeGreaterThan(0);
  });
});
