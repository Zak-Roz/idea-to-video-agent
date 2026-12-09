/**
 * AC-20. `--fresh` pays for every call again although an identical run is in
 * the cache; the next identical run replays the fresh one; a crash inside a
 * fresh run costs nothing extra. SPEC.md, sections 3 and 9.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, type Manifest } from "../../src/contracts/index.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, readEvents, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

/** Hashes of the raw takes of a run: the files the speech model produced. */
function takeHashes(manifest: Manifest): string[] {
  return manifest.artifacts
    .filter((file) => file.model === TEST_MODELS.speech)
    .map((file) => file.sha256);
}

async function cacheHits(runDir: string): Promise<number> {
  return (await readEvents(runDir)).filter((event) => event.type === "cache_hit").length;
}

describe("AC-20 fresh run", () => {
  it("pays for every call again, and is what the next identical run replays", async () => {
    const test = await startTestRun(sandbox);

    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    const callsPerRun = test.world.calls.length;
    expect(takeHashes(first.manifest)).toHaveLength(1);

    const fresh = await test.run({ idea: QUOTED_IDEA, fresh: true });
    expect(fresh.exitCode, fresh.message).toBe(EXIT.ok);
    expect(fresh.runId).not.toBe(first.runId);
    // Nothing came from the first run: the same calls were made a second time.
    expect(test.world.calls.length).toBe(2 * callsPerRun);
    expect(fresh.manifest.cost.totalUsd).toBeCloseTo(first.manifest.cost.totalUsd, 6);
    expect(await cacheHits(fresh.runDir)).toBe(await cacheHits(first.runDir));
    // The speech model was really asked again: it made another take.
    expect(takeHashes(fresh.manifest)).toHaveLength(1);
    expect(takeHashes(fresh.manifest)).not.toEqual(takeHashes(first.manifest));

    // A plain run afterwards is free, and it replays the fresh run, not the first.
    const third = await test.run({ idea: QUOTED_IDEA });
    expect(third.exitCode, third.message).toBe(EXIT.ok);
    expect(test.world.calls.length).toBe(2 * callsPerRun);
    expect(third.manifest.cost.totalUsd).toBe(0);
    expect(takeHashes(third.manifest)).toEqual(takeHashes(fresh.manifest));
    expect(await fileExists(join(third.runDir, "final.mp4"))).toBe(true);
  });

  it("does not pay twice for its own work when it crashes and is resumed", async () => {
    // Image calls 1 and 2 belong to the first run. The fresh run makes its
    // first keyframe (call 3) and crashes while asking for the second (call 4).
    const test = await startTestRun(sandbox, {
      images: { calls: [undefined, undefined, undefined, { crash: "simulated crash" }] },
    });
    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    expect(test.world.count({ capability: "image" })).toBe(2);

    await expect(test.run({ idea: QUOTED_IDEA, fresh: true })).rejects.toThrow("simulated crash");
    const runIds = (await readdir(test.runsDir)).filter((runId) => runId !== first.runId);
    expect(runIds).toHaveLength(1);

    const resumed = await test.run({ resumeRunId: runIds[0] ?? "" });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);

    // The resumed run is still fresh: it took nothing from the first run.
    expect(test.world.count({ task: "script" })).toBe(2);
    expect(test.world.count({ capability: "tts" })).toBe(2);
    expect(test.world.count({ capability: "video" })).toBe(4);
    // But the keyframe it had paid for before the crash was not bought again:
    // two images per run, plus the one call that crashed.
    expect(test.world.count({ capability: "image", outcome: "ok" })).toBe(4);
    expect(test.world.count({ capability: "image" })).toBe(5);
  });

  it("is refused together with a run to resume", async () => {
    const test = await startTestRun(sandbox);
    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    const calls = test.world.calls.length;

    const result = await test.run({ resumeRunId: first.runId, fresh: true });
    expect(result.exitCode).toBe(EXIT.invalid);
    expect(test.world.calls.length).toBe(calls);
  });
});
