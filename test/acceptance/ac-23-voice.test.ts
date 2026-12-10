/**
 * AC-23. The voice suits the character. The script names the kind of voice,
 * female or male, and every take of the run uses a voice of that kind: the
 * one that replaces the first voice on the last attempt of a set too.
 * SPEC.md, sections 6 and 8.
 *
 * It was found by a person watching a live result: a man spoke in a woman's
 * voice, because two takes had been rejected and the third attempt switched
 * to the only other voice there was.
 */
import { describe, expect, it } from "vitest";
import { EXIT, ScriptSchema } from "../../src/contracts/index.js";
import type { FakeWorld, Scenario } from "../fakes/world.js";
import { MISHEARD, QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import { readRunFile, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;
const FEMALE = TEST_MODELS.voices.female;
const MALE = TEST_MODELS.voices.male;

/** A script whose character is a man. */
const A_MAN: Scenario["script"] = {
  rest: {
    character: {
      description: "A man in his fifties with short grey hair and a worn flight suit",
      voiceKind: "male",
    },
  },
};

function rejected(takes: number[]): Scenario["mishear"] {
  return takes.flatMap((take) => [
    { model: RECOGNIZER_A, take, text: MISHEARD },
    { model: RECOGNIZER_B, take, text: MISHEARD },
  ]);
}

function voicesUsed(world: FakeWorld): (string | undefined)[] {
  return world.select({ capability: "tts" }).map((call) => call.tts?.voice);
}

describe("AC-23 the voice suits the character", () => {
  it("gives a woman the first female voice and a man the first male voice", async () => {
    const woman = await startTestRun(sandbox);
    const first = await woman.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    expect(voicesUsed(woman.world)).toEqual([FEMALE[0]]);
    const womanScript = await readRunFile(first.runDir, "script.json", ScriptSchema);
    expect(womanScript.character).toMatchObject({ voiceKind: "female", voice: FEMALE[0] });

    const man = await startTestRun(sandbox, { script: A_MAN });
    const second = await man.run({ idea: QUOTED_IDEA });
    expect(second.exitCode, second.message).toBe(EXIT.ok);
    expect(voicesUsed(man.world)).toEqual([MALE[0]]);
    const manScript = await readRunFile(second.runDir, "script.json", ScriptSchema);
    expect(manScript.character).toMatchObject({ voiceKind: "male", voice: MALE[0] });
  });

  it("asks the script model for a kind of voice, and offers it no voice names", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const call = test.world.select({ task: "script" })[0];
    const said = `${call?.llm?.system ?? ""}\n${call?.llm?.prompt ?? ""}`;
    for (const voice of [...FEMALE, ...MALE]) expect(said).not.toContain(voice);
  });

  it("keeps a man's voice male when the third attempt changes voice", async () => {
    const test = await startTestRun(sandbox, { script: A_MAN, mishear: rejected([1, 2]) });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    // Two takes in the first male voice were rejected; the third is the other
    // male voice, never a female one.
    expect(voicesUsed(test.world)).toEqual([MALE[0], MALE[0], MALE[1]]);
  });

  it("keeps a woman's voice female when the third attempt changes voice", async () => {
    const test = await startTestRun(sandbox, { mishear: rejected([1, 2]) });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expect(voicesUsed(test.world)).toEqual([FEMALE[0], FEMALE[0], FEMALE[1]]);
  });

  it("starts the next set of attempts, after a resume, in the first voice of the same kind", async () => {
    const test = await startTestRun(sandbox, { script: A_MAN, mishear: rejected([1, 2, 3]) });
    const failed = await test.run({ idea: QUOTED_IDEA });
    expect(failed.exitCode).toBe(EXIT.gateFailed);

    const resumed = await test.run({ resumeRunId: failed.runId });
    expect(resumed.exitCode, resumed.message).toBe(EXIT.ok);
    expect(voicesUsed(test.world)).toEqual([MALE[0], MALE[0], MALE[1], MALE[0]]);
  });
});
