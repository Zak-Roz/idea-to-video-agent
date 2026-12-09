/**
 * AC-17. The pronunciation check is soft: `yes` triggers exactly one new take,
 * `unsure` only warns, and neither can fail the run. SPEC.md, section 7.2.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import { analyzeAudio } from "../fakes/audio.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { FFMPEG } from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import { gatesNamed, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

describe("AC-17 pronunciation check", () => {
  it("passes a take the judge has no complaint about", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const judged = test.world.select({ task: "pronunciation_judge" });
    expect(judged).toHaveLength(1);
    // The judge listens: it is given the take, not only the text.
    expect(judged[0]?.model).toBe(TEST_MODELS.judge);
    expect(judged[0]?.llm?.mediaCount).toBeGreaterThanOrEqual(1);
    expect(test.world.count({ capability: "tts" })).toBe(1);

    const gates = gatesNamed(result.manifest, "speech.pronunciation");
    expect(gates.map((gate) => gate.verdict)).toEqual(["pass"]);
    expect(gates.every((gate) => !gate.hard)).toBe(true);
  });

  it("makes one new take when the judge hears a mispronounced word, and uses that take", async () => {
    const test = await startTestRun(sandbox, {
      pronunciationJudge: {
        calls: [
          {
            anyWordMispronounced: "yes",
            words: ["lighthouse"],
            notes: "stress on the second syllable",
          },
        ],
      },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(2);
    expect(test.world.count({ task: "pronunciation_judge" })).toBe(2);
    const heard = await analyzeAudio(join(result.runDir, "final.mp4"), FFMPEG);
    expect(heard.segments.map((segment) => segment.take)).toEqual([2]);
  });

  it("never fails the run, and never asks for more than one new take", async () => {
    const test = await startTestRun(sandbox, {
      pronunciationJudge: { rest: { anyWordMispronounced: "yes", words: ["midnight"] } },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(2);
    const gates = gatesNamed(result.manifest, "speech.pronunciation");
    expect(gates.length).toBeGreaterThanOrEqual(2);
    expect(gates.every((gate) => !gate.hard)).toBe(true);
    // The complaint that was not acted on stays visible in the report.
    expect(gates.at(-1)?.verdict).not.toBe("pass");
    expect(gates.at(-1)?.details).toContain("midnight");
  });

  it("records an unsure answer as a warning and keeps the take", async () => {
    const test = await startTestRun(sandbox, {
      pronunciationJudge: { calls: [{ anyWordMispronounced: "unsure" }] },
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(gatesNamed(result.manifest, "speech.pronunciation").map((gate) => gate.verdict)).toEqual(
      ["warn"],
    );
  });
});
