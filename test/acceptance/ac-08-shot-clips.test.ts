/**
 * AC-08. Shot clips: a failure on the primary model leads to a retry, then the
 * fallback, then exit 1; transport errors do not use up attempts; `final.mp4`
 * exists only when the lip-activity gate passed. SPEC.md, sections 7.4 and 8.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import type { FakeWorld } from "../fakes/world.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, gatesNamed, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();
const PRIMARY = TEST_MODELS.dialogueClip.primary;
const FALLBACK = TEST_MODELS.dialogueClip.fallback;
const SILENT_PRIMARY = TEST_MODELS.establishingClip.primary;
const SILENT_FALLBACK = TEST_MODELS.establishingClip.fallback;
const REFUSED = { error: { kind: "rejected" } } as const;

function dialogueModels(world: FakeWorld): string[] {
  return world.select({ capability: "video", videoKind: "audio_driven" }).map((call) => call.model);
}

describe("AC-08 dialogue clip", () => {
  it("retries on the primary model after a refused request", async () => {
    const test = await startTestRun(sandbox, { clips: { [PRIMARY]: { calls: [REFUSED] } } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const calls = test.world.select({ capability: "video", videoKind: "audio_driven" });
    expect(calls.map((call) => call.model)).toEqual([PRIMARY, PRIMARY]);
    expect(calls.map((call) => call.video?.attempt)).toEqual([1, 2]);
  });

  it("rejects a black clip and a sideways clip, then succeeds on the fallback model", async () => {
    const test = await startTestRun(sandbox, {
      clips: { [PRIMARY]: { calls: [{ look: "black" }, { landscape: true }] } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(verdicts(result.manifest, "clip.motion")).toContain("fail");
    expect(verdicts(result.manifest, "clip.format")).toContain("fail");
  });

  it("rejects a frozen clip and a clip shorter than the speech", async () => {
    const test = await startTestRun(sandbox, {
      clips: { [PRIMARY]: { calls: [{ look: "frozen" }, { durationDeltaSec: -1.5 }] } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(verdicts(result.manifest, "clip.motion")).toContain("fail");
    expect(verdicts(result.manifest, "clip.duration")).toContain("fail");
  });

  it("ends the run with exit 1 when the primary and the fallback are exhausted", async () => {
    const test = await startTestRun(sandbox, {
      clips: { [PRIMARY]: { rest: REFUSED }, [FALLBACK]: { rest: REFUSED } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.status).toBe("failed");
    expect(result.manifest.failure?.stage).toBe("shots");
    expect(result.manifest.failure?.resumeCommand).toContain(`--resume ${result.runId}`);
    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
  });

  it("does not count transport errors as attempts and honours Retry-After", async () => {
    const test = await startTestRun(sandbox, {
      clips: {
        [PRIMARY]: {
          calls: [
            { error: { kind: "transport" } },
            { error: { kind: "transport", retryAfterSec: 7 } },
          ],
        },
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const calls = test.world.select({ capability: "video", videoKind: "audio_driven" });
    expect(calls.map((call) => call.model)).toEqual([PRIMARY, PRIMARY, PRIMARY]);
    expect(calls.map((call) => call.video?.attempt)).toEqual([1, 1, 1]);
    expect(test.sleeps.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...test.sleeps)).toBeGreaterThanOrEqual(7000);
  });
});

describe("AC-08 lip-activity gate", () => {
  it("never produces final.mp4 when the mouth does not move", async () => {
    const test = await startTestRun(sandbox, { lipJudge: { rest: { mouthShapeChanges: "no" } } });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.failure).toMatchObject({ stage: "shots", gate: "clip.lip_activity" });
    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY, FALLBACK]);
    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
    expect(result.manifest.final).toBeUndefined();
  });

  it("fails the clip when the speaker's face does not stay in view", async () => {
    const test = await startTestRun(sandbox, {
      lipJudge: { calls: [{ sameFaceThroughout: "no" }] },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY]);
    expect(verdicts(result.manifest, "clip.lip_activity")).toEqual(["fail", "pass"]);
  });

  it("re-checks an unsure answer once and accepts the clip if the re-check is clear", async () => {
    const test = await startTestRun(sandbox, {
      lipJudge: { calls: [{ mouthShapeChanges: "unsure" }] },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ task: "lip_judge" })).toBe(2);
    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    const lip = gatesNamed(result.manifest, "clip.lip_activity");
    expect(lip.at(-1)?.verdict).toBe("pass");
    expect(lip.every((gate) => gate.hard)).toBe(true);
  });

  it("fails the clip when the re-check is unsure as well", async () => {
    const test = await startTestRun(sandbox, {
      lipJudge: { calls: [{ mouthShapeChanges: "unsure" }, { mouthShapeChanges: "unsure" }] },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ task: "lip_judge" })).toBe(3);
    expect(dialogueModels(test.world)).toEqual([PRIMARY, PRIMARY]);
  });

  it("shows the judge frames of the clip", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    for (const call of test.world.select({ task: "lip_judge" })) {
      expect(call.model).toBe(TEST_MODELS.judge);
      expect(call.llm?.mediaCount).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("AC-08 establishing clip", () => {
  it("falls back to the second video model after two failures on the first", async () => {
    const test = await startTestRun(sandbox, { clips: { [SILENT_PRIMARY]: { rest: REFUSED } } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const models = test.world
      .select({ capability: "video", videoKind: "image_to_video" })
      .map((call) => call.model);
    expect(models).toEqual([SILENT_PRIMARY, SILENT_PRIMARY, SILENT_FALLBACK]);
  });

  it("ends the run with exit 1 when both establishing models are exhausted", async () => {
    const test = await startTestRun(sandbox, {
      clips: { [SILENT_PRIMARY]: { rest: REFUSED }, [SILENT_FALLBACK]: { rest: REFUSED } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.failure?.stage).toBe("shots");
    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
  });
});
