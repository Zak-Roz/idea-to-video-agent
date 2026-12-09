/**
 * AC-05. Verbatim gate: two exact matches pass; when exactly one of the two
 * recognizers matches, the third is consulted and two of three pass; otherwise
 * a new take; three failed takes end the run with exit 1 and a report.
 */
import { describe, expect, it } from "vitest";
import { ATTEMPTS, EXIT } from "../../src/contracts/index.js";
import { MISHEARD, QUOTED_IDEA, QUOTED_LINE } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, readManifest, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;
const TIE_BREAK = TEST_MODELS.recognizerTieBreak;

describe("AC-05 verbatim gate", () => {
  it("passes on the first take when both recognizers hear the line", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(test.world.count({ capability: "stt", model: RECOGNIZER_A })).toBeGreaterThanOrEqual(1);
    expect(test.world.count({ capability: "stt", model: RECOGNIZER_B })).toBeGreaterThanOrEqual(1);
    // Nobody disagreed, so the third recognizer was never paid for.
    expect(test.world.count({ capability: "stt", model: TIE_BREAK })).toBe(0);
    expect(verdicts(result.manifest, "speech.verbatim")).toEqual(["pass"]);
  });

  it("consults the third recognizer when one of the two disagrees, and two of three pass", async () => {
    const test = await startTestRun(sandbox, {
      mishear: [{ model: RECOGNIZER_A, take: 1, text: MISHEARD }],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(test.world.count({ capability: "stt", model: TIE_BREAK })).toBeGreaterThanOrEqual(1);
    expect(verdicts(result.manifest, "speech.verbatim")).toEqual(["pass"]);
  });

  it("asks for a new take when the third recognizer disagrees too", async () => {
    const test = await startTestRun(sandbox, {
      mishear: [
        { model: RECOGNIZER_A, take: 1, text: MISHEARD },
        { model: TIE_BREAK, take: 1, text: MISHEARD },
      ],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.select({ capability: "tts" }).map((call) => call.tts?.attempt)).toEqual([
      1, 2,
    ]);
    expect(verdicts(result.manifest, "speech.verbatim")).toEqual(["fail", "pass"]);
  });

  it("does not consult the third recognizer when both of the two disagree", async () => {
    const test = await startTestRun(sandbox, {
      mishear: [
        { model: RECOGNIZER_A, take: 1, text: MISHEARD },
        { model: RECOGNIZER_B, take: 1, text: MISHEARD },
      ],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(2);
    // Two of three can no longer be reached, so the third call would be wasted.
    expect(test.world.count({ capability: "stt", model: TIE_BREAK })).toBe(0);
    expect(verdicts(result.manifest, "speech.verbatim")).toEqual(["fail", "pass"]);
  });

  it("ends the run with exit 1 and a report after three failed takes", async () => {
    const everyTake = [1, 2, 3].flatMap((take) => [
      { model: RECOGNIZER_A, take, text: MISHEARD },
      { model: RECOGNIZER_B, take, text: MISHEARD },
    ]);
    const test = await startTestRun(sandbox, { mishear: everyTake });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.message).toContain("speech.verbatim");
    expect(result.manifest.status).toBe("failed");
    expect(result.manifest.failure).toMatchObject({ stage: "speech", gate: "speech.verbatim" });
    expect(result.manifest.failure?.resumeCommand).toContain(`--resume ${result.runId}`);
    expect(verdicts(result.manifest, "speech.verbatim")).toEqual(["fail", "fail", "fail"]);

    // Three takes of the same line; the third in a different voice.
    const takes = test.world.select({ capability: "tts" });
    expect(takes).toHaveLength(ATTEMPTS.speech);
    expect(takes.map((call) => call.tts?.text)).toEqual([QUOTED_LINE, QUOTED_LINE, QUOTED_LINE]);
    expect(takes[1]?.tts?.voice).toBe(takes[0]?.tts?.voice);
    expect(takes[2]?.tts?.voice).not.toBe(takes[0]?.tts?.voice);

    // Nothing expensive was made, and there is no video to mistake for a result.
    expect(test.world.count({ capability: "image" })).toBe(0);
    expect(test.world.count({ capability: "video" })).toBe(0);
    expect(await fileExists(`${result.runDir}/final.mp4`)).toBe(false);
    expect((await readManifest(result.runDir)).status).toBe("failed");
  });
});
