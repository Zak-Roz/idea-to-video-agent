/**
 * AC-19. `--resume` after a failure. After a failed gate the finished stages
 * are kept and the failed stage gets new attempts; after the cost cap the run
 * continues under a higher cap; nothing is paid twice either way; on a run
 * that passed it changes nothing. SPEC.md, sections 3 and 8.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import type { FakeWorld } from "../fakes/world.js";
import { MISHEARD, QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import {
  fileExists,
  listFiles,
  readManifest,
  startTestRun,
  useSandbox,
  verdicts,
} from "../support/run.js";

const sandbox = useSandbox();
const PRIMARY = TEST_MODELS.dialogueClip.primary;
const FALLBACK = TEST_MODELS.dialogueClip.fallback;
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;
const REFUSED = { error: { kind: "rejected" } } as const;

/** Paid work of the stages that come before the clips. */
function beforeClips(world: FakeWorld) {
  return {
    script: world.count({ task: "script" }),
    takes: world.count({ capability: "tts" }),
    pronunciation: world.count({ task: "pronunciation_judge" }),
    images: world.count({ capability: "image" }),
    keyframeJudges:
      world.count({ task: "establishing_keyframe_judge" }) +
      world.count({ task: "dialogue_keyframe_judge" }),
  };
}

/** No recognizer was paid twice for the same audio. */
function expectNoRepeatedTranscription(world: FakeWorld): void {
  const transcribed = world
    .select({ capability: "stt" })
    .map((call) => `${call.model}:${call.stt?.audioSha256}`);
  expect(new Set(transcribed).size).toBe(transcribed.length);
}

describe("AC-19 resume after a failed gate", () => {
  it("gives the failed stage new attempts and keeps the stages before it", async () => {
    const test = await startTestRun(sandbox, {
      clips: { [PRIMARY]: { calls: [REFUSED, REFUSED] }, [FALLBACK]: { calls: [REFUSED] } },
    });
    const failed = await test.run({ idea: QUOTED_IDEA });
    expect(failed.exitCode).toBe(EXIT.gateFailed);
    expect(failed.manifest.failure?.stage).toBe("shots");
    expect(failed.manifest.failure?.resumeCommand).toContain(`--resume ${failed.runId}`);
    const before = beforeClips(test.world);

    const resumed = await test.run({ resumeRunId: failed.runId });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);
    expect(resumed.runId).toBe(failed.runId);

    // The script, the take and the keyframes were made once.
    expect(beforeClips(test.world)).toEqual(before);
    expectNoRepeatedTranscription(test.world);
    // One more dialogue clip was asked for, and this time the model made it.
    const dialogue = test.world.select({ capability: "video", videoKind: "audio_driven" });
    expect(dialogue.map((call) => call.model)).toEqual([PRIMARY, PRIMARY, FALLBACK, PRIMARY]);

    expect(await fileExists(join(resumed.runDir, "final.mp4"))).toBe(true);
    const manifest = await readManifest(resumed.runDir);
    expect(manifest.status).toBe("passed");
    expect(manifest.failure).toBeUndefined();
    expect(manifest.final).toBeDefined();
    // The report covers the whole run, not only the part after the resume.
    expect(manifest.cost.totalUsd).toBeCloseTo(test.world.totalCostUsd(), 6);
  });

  it("makes a new take after three that failed, and keeps the three", async () => {
    const everyTake = [1, 2, 3].flatMap((take) => [
      { model: RECOGNIZER_A, take, text: MISHEARD },
      { model: RECOGNIZER_B, take, text: MISHEARD },
    ]);
    const test = await startTestRun(sandbox, { mishear: everyTake });
    const failed = await test.run({ idea: QUOTED_IDEA });
    expect(failed.exitCode).toBe(EXIT.gateFailed);
    expect(failed.manifest.failure).toMatchObject({ stage: "speech", gate: "speech.verbatim" });
    const scripts = test.world.count({ task: "script" });

    const resumed = await test.run({ resumeRunId: failed.runId });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);

    // The fourth take is a new generation, not one of the three again.
    expect(test.world.select({ capability: "tts" }).map((call) => call.tts?.attempt)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(test.world.count({ task: "script" })).toBe(scripts);
    expectNoRepeatedTranscription(test.world);

    // The failed takes stay as evidence, and so do their verdicts.
    const files = await listFiles(resumed.runDir);
    for (const take of [1, 2, 3, 4]) {
      expect(
        files.some((file) => file.startsWith(`speech/take-${take}.`)),
        `speech/take-${take}.* is missing`,
      ).toBe(true);
    }
    const verbatim = verdicts(resumed.manifest, "speech.verbatim");
    expect(verbatim.filter((verdict) => verdict === "fail").length).toBeGreaterThanOrEqual(3);
    expect(verbatim.at(-1)).toBe("pass");
    expect(resumed.manifest.cost.totalUsd).toBeCloseTo(test.world.totalCostUsd(), 6);
  });
});

describe("AC-19 resume after the cost cap", () => {
  it("stops again under the old cap and finishes under a higher one, paying for nothing twice", async () => {
    // What the same run costs, and how many calls it takes, with no cap in the way.
    const reference = await startTestRun(sandbox);
    const whole = await reference.run({ idea: QUOTED_IDEA });
    expect(whole.exitCode, whole.message).toBe(EXIT.ok);

    const test = await startTestRun(sandbox);
    const stopped = await test.run({ idea: QUOTED_IDEA, maxCostUsd: 0.2 });
    expect(stopped.exitCode).toBe(EXIT.budget);
    const callsWhenStopped = test.world.calls.length;
    expect(callsWhenStopped).toBeGreaterThan(0);

    const again = await test.run({ resumeRunId: stopped.runId });
    expect(again.exitCode).toBe(EXIT.budget);
    expect(again.manifest.status).toBe("budget_exceeded");
    expect(test.world.calls.length).toBe(callsWhenStopped);

    const resumed = await test.run({ resumeRunId: stopped.runId, maxCostUsd: 1 });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);
    expect(resumed.manifest.status).toBe("passed");
    expect(await fileExists(join(resumed.runDir, "final.mp4"))).toBe(true);

    // Stopped and resumed, the run made exactly the calls an uninterrupted run makes.
    expect(test.world.calls.length).toBe(reference.world.calls.length);
    expect(test.world.calls.every((call) => call.outcome === "ok")).toBe(true);
    expect(resumed.manifest.cost.totalUsd).toBeCloseTo(test.world.totalCostUsd(), 6);
    expect(resumed.manifest.cost.totalUsd).toBeCloseTo(whole.manifest.cost.totalUsd, 6);
  });
});

describe("AC-19 resume of a run that passed", () => {
  it("reports the same result and calls no provider", async () => {
    const test = await startTestRun(sandbox);
    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    const calls = test.world.calls.length;

    const again = await test.run({ resumeRunId: first.runId });
    expect(again.exitCode).toBe(EXIT.ok);
    expect(again.manifest).toEqual(first.manifest);
    expect(test.world.calls.length).toBe(calls);
  });
});
