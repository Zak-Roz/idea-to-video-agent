/**
 * AC-21. A judge that fails or answers outside its schema has said nothing
 * about the artifact. It is asked again about the same artifact; with no
 * verdict a hard gate fails without a replacement being generated, and the
 * pronunciation check only warns. SPEC.md, section 7.6.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATTEMPTS, EXIT, type LipJudge } from "../../src/contracts/index.js";
import type { FakeWorld, Scenario } from "../fakes/world.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();
const PRIMARY = TEST_MODELS.dialogueClip.primary;
const REFUSED = { error: { kind: "rejected" } } as const;
const TIMED_OUT = { error: { kind: "timeout" } } as const;
/** What a model returns when it ignores the schema it was given. */
const OFF_SCHEMA = { mouthShapeChanges: "probably" } as unknown as Partial<LipJudge>;

/** The lip judge fails, answers off-schema and fails again; after that it works. */
const THREE_ASKS_WITHOUT_A_VERDICT: Scenario = {
  llmFaults: { lip_judge: { calls: [REFUSED, undefined, TIMED_OUT] } },
  lipJudge: { calls: [undefined, OFF_SCHEMA] },
};

function dialogueModels(world: FakeWorld): string[] {
  return world.select({ capability: "video", videoKind: "audio_driven" }).map((call) => call.model);
}

function keyframeJudgeCalls(world: FakeWorld): number {
  return (
    world.count({ task: "establishing_keyframe_judge" }) +
    world.count({ task: "dialogue_keyframe_judge" })
  );
}

describe("AC-21 lip judge without a verdict", () => {
  it("asks again about the same clip when the call fails", async () => {
    const test = await startTestRun(sandbox, { llmFaults: { lip_judge: { calls: [REFUSED] } } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    expect(test.world.count({ task: "lip_judge" })).toBe(2);
    const lip = verdicts(result.manifest, "clip.lip_activity");
    expect(lip).not.toContain("fail");
    expect(lip.at(-1)).toBe("pass");
  });

  it("asks again when the answer does not match the schema, and does not replay that answer", async () => {
    const test = await startTestRun(sandbox, { lipJudge: { calls: [OFF_SCHEMA] } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    expect(test.world.count({ task: "lip_judge" })).toBe(2);
    expect(verdicts(result.manifest, "clip.lip_activity").at(-1)).toBe("pass");
  });

  it("fails the gate without making another clip, and a resume only asks the judge", async () => {
    const test = await startTestRun(sandbox, THREE_ASKS_WITHOUT_A_VERDICT);
    const failed = await test.run({ idea: QUOTED_IDEA });

    expect(failed.exitCode).toBe(EXIT.gateFailed);
    expect(failed.manifest.failure).toMatchObject({ stage: "shots", gate: "clip.lip_activity" });
    expect(test.world.count({ task: "lip_judge" })).toBe(ATTEMPTS.judgeAsks);
    // The clip was never judged, so it was not replaced: one generation, no fallback.
    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    expect(await fileExists(join(failed.runDir, "final.mp4"))).toBe(false);

    const resumed = await test.run({ resumeRunId: failed.runId });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);
    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    expect(test.world.count({ task: "lip_judge" })).toBe(ATTEMPTS.judgeAsks + 1);
    expect(await fileExists(join(resumed.runDir, "final.mp4"))).toBe(true);
  });

  it("keeps the clip in the cache, so the same idea run again pays only for the judge", async () => {
    const test = await startTestRun(sandbox, THREE_ASKS_WITHOUT_A_VERDICT);
    const failed = await test.run({ idea: QUOTED_IDEA });
    expect(failed.exitCode).toBe(EXIT.gateFailed);
    const paidBefore = {
      takes: test.world.count({ capability: "tts" }),
      images: test.world.count({ capability: "image" }),
    };

    const second = await test.run({ idea: QUOTED_IDEA });
    expect(second.exitCode, second.message).toBe(EXIT.ok);
    expect(second.runId).not.toBe(failed.runId);
    expect(dialogueModels(test.world)).toEqual([PRIMARY]);
    expect(test.world.count({ task: "lip_judge" })).toBe(ATTEMPTS.judgeAsks + 1);
    expect(test.world.count({ capability: "tts" })).toBe(paidBefore.takes);
    expect(test.world.count({ capability: "image" })).toBe(paidBefore.images);
  });
});

describe("AC-21 keyframe judge without a verdict", () => {
  it("asks again about the same image when the call fails", async () => {
    const test = await startTestRun(sandbox, {
      llmFaults: { dialogue_keyframe_judge: { calls: [REFUSED] } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    // Two shots, one image each: nothing was regenerated.
    expect(test.world.count({ capability: "image" })).toBe(2);
    expect(test.world.count({ task: "dialogue_keyframe_judge" })).toBe(2);
    expect(verdicts(result.manifest, "keyframe.judge")).not.toContain("fail");
  });

  it("fails the gate without making another image when no verdict comes", async () => {
    const test = await startTestRun(sandbox, {
      llmFaults: {
        dialogue_keyframe_judge: { rest: REFUSED },
        establishing_keyframe_judge: { rest: REFUSED },
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.failure).toMatchObject({ stage: "keyframes", gate: "keyframe.judge" });
    // At most one image per shot, whichever order the keyframes are made in.
    expect(test.world.count({ capability: "image" })).toBeLessThanOrEqual(2);
    expect(keyframeJudgeCalls(test.world)).toBeGreaterThanOrEqual(ATTEMPTS.judgeAsks);
    expect(keyframeJudgeCalls(test.world)).toBeLessThanOrEqual(2 * ATTEMPTS.judgeAsks);
    expect(test.world.count({ capability: "video" })).toBe(0);
  });
});

describe("AC-21 pronunciation judge without a verdict", () => {
  it("warns and keeps the take", async () => {
    const test = await startTestRun(sandbox, {
      llmFaults: { pronunciation_judge: { rest: REFUSED } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(test.world.count({ task: "pronunciation_judge" })).toBeLessThanOrEqual(
      ATTEMPTS.judgeAsks,
    );
    const pronunciation = verdicts(result.manifest, "speech.pronunciation");
    expect(pronunciation).not.toContain("fail");
    expect(pronunciation.at(-1)).toBe("warn");
  });
});
