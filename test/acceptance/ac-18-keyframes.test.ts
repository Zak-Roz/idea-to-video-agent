/**
 * AC-18. Keyframe gate: an image of the wrong size or one the judge rejects is
 * regenerated, at most 3 attempts per shot, then exit 1; no video is made
 * before both keyframes pass. SPEC.md, sections 4 and 7.3.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ATTEMPTS, EXIT } from "../../src/contracts/index.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, gatesNamed, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();

describe("AC-18 keyframe gate", () => {
  it("accepts two good keyframes and shows each of them to a judge of another model", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "image" })).toBe(2);
    const judged = [
      ...test.world.select({ task: "establishing_keyframe_judge" }),
      ...test.world.select({ task: "dialogue_keyframe_judge" }),
    ];
    expect(judged).toHaveLength(2);
    for (const call of judged) {
      expect(call.model).toBe(TEST_MODELS.judge);
      expect(call.model).not.toBe(TEST_MODELS.keyframes);
      expect(call.llm?.mediaCount).toBeGreaterThanOrEqual(1);
    }
    expect(verdicts(result.manifest, "keyframe.format")).toEqual(["pass", "pass"]);
    expect(verdicts(result.manifest, "keyframe.judge")).toEqual(["pass", "pass"]);
    expect(gatesNamed(result.manifest, "keyframe.judge").every((gate) => gate.shotId)).toBe(true);
  });

  it("regenerates an image that is not 9:16 and one that is too small", async () => {
    const test = await startTestRun(sandbox, {
      images: {
        calls: [
          { width: 1024, height: 1024 },
          { width: 360, height: 640 },
        ],
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "image" })).toBe(4);
    const format = verdicts(result.manifest, "keyframe.format");
    expect(format.filter((verdict) => verdict === "fail")).toHaveLength(2);
    expect(format.filter((verdict) => verdict === "pass")).toHaveLength(2);
    // A wrong-sized image is not worth a judge call.
    expect(
      test.world.count({ task: "establishing_keyframe_judge" }) +
        test.world.count({ task: "dialogue_keyframe_judge" }),
    ).toBe(2);
  });

  it("only warns when the mouth is not closed", async () => {
    const test = await startTestRun(sandbox, {
      dialogueKeyframeJudge: {
        rest: { mouthClosed: "no", notes: "the lips are slightly parted in a smile" },
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    // The portrait is kept: one image per shot, and the answer is on record.
    expect(test.world.count({ capability: "image" })).toBe(2);
    expect(test.world.count({ task: "dialogue_keyframe_judge" })).toBe(1);
    expect(verdicts(result.manifest, "keyframe.judge").sort()).toEqual(["pass", "warn"]);
  });

  it("regenerates the dialogue keyframe when the judge says no, or is unsure about the face", async () => {
    const test = await startTestRun(sandbox, {
      dialogueKeyframeJudge: {
        calls: [
          { faceFullyVisible: "no", notes: "a hand covers the mouth" },
          { faceRoughlyFrontal: "unsure" },
        ],
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ task: "dialogue_keyframe_judge" })).toBe(3);
    expect(test.world.count({ capability: "image" })).toBe(4);
  });

  it("only warns when the judge is unsure about something other than the face", async () => {
    const test = await startTestRun(sandbox, {
      establishingKeyframeJudge: { calls: [{ matchesCharacterAndSetting: "unsure" }] },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "image" })).toBe(2);
    expect(verdicts(result.manifest, "keyframe.judge").sort()).toEqual(["pass", "warn"]);
  });

  it("ends the run with exit 1 after three rejected keyframes, before any video is made", async () => {
    const test = await startTestRun(sandbox, {
      dialogueKeyframeJudge: { rest: { noRenderedText: "no", notes: "a caption is burned in" } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.failure).toMatchObject({ stage: "keyframes", gate: "keyframe.judge" });
    expect(test.world.count({ task: "dialogue_keyframe_judge" })).toBe(ATTEMPTS.keyframesPerShot);
    expect(test.world.count({ capability: "video" })).toBe(0);
    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
  });
});
