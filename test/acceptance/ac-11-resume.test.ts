/**
 * AC-11. A run interrupted after the speech stage and resumed does not call
 * the providers again for finished stages. The interruption is a crash: the
 * image model throws something that is not a `ProviderError`.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import type { FakeWorld } from "../fakes/world.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { fileExists, readManifest, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

function finishedWork(world: FakeWorld) {
  return {
    script: world.count({ task: "script" }),
    takes: world.count({ capability: "tts" }),
    pronunciation: world.count({ task: "pronunciation_judge" }),
    transcriptions: world.count({ capability: "stt" }),
  };
}

describe("AC-11 resume", () => {
  it("continues a crashed run without paying again for finished stages", async () => {
    const test = await startTestRun(sandbox, { images: { calls: [{ crash: "simulated crash" }] } });

    // A crash is not a handled outcome: it comes out of the pipeline as it is.
    await expect(test.run({ idea: QUOTED_IDEA })).rejects.toThrow("simulated crash");

    const runIds = await readdir(test.runsDir);
    expect(runIds).toHaveLength(1);
    const runId = runIds[0] ?? "";
    const before = finishedWork(test.world);
    expect(before).toMatchObject({ script: 1, takes: 1 });
    expect(before.transcriptions).toBeGreaterThanOrEqual(2);
    expect(test.world.count({ capability: "video" })).toBe(0);

    const resumed = await test.run({ resumeRunId: runId });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);
    expect(resumed.runId).toBe(runId);
    expect(resumed.runDir).toBe(join(test.runsDir, runId));

    const after = finishedWork(test.world);
    expect(after.script).toBe(before.script);
    expect(after.takes).toBe(before.takes);
    expect(after.pronunciation).toBe(before.pronunciation);
    // The take is not transcribed again: across the crash and the resume, no
    // recognizer was given the same audio twice.
    const transcribed = test.world
      .select({ capability: "stt" })
      .map((call) => `${call.model}:${call.stt?.audioSha256}`);
    expect(new Set(transcribed).size).toBe(transcribed.length);

    expect(await fileExists(join(resumed.runDir, "final.mp4"))).toBe(true);
    const manifest = await readManifest(resumed.runDir);
    expect(manifest.status).toBe("passed");
    expect(manifest.idea).toBe(QUOTED_IDEA);
  });

  it("rejects a run id that does not exist with exit 2", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ resumeRunId: "20200101-000000-abcdef" });
    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toContain("20200101-000000-abcdef");
    expect(test.world.calls).toEqual([]);
  });

  it("rejects a request with neither an idea nor a run to resume with exit 2", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({});
    expect(result.exitCode).toBe(EXIT.invalid);
    expect(test.world.calls).toEqual([]);
  });
});
