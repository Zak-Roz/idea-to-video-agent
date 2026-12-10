/**
 * AC-06. A take that was cut off fails the truncation gate: it ends at full
 * level instead of dying away. A complete take passes although it has almost
 * no silence after its last word, as real takes do. SPEC.md, section 7.1.
 */
import { describe, expect, it } from "vitest";
import { ATTEMPTS, EXIT } from "../../src/contracts/index.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { fileExists, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();
const CUT_SHORT = { cutOff: true };

describe("AC-06 truncation gate", () => {
  it("accepts a complete take with next to no silence after its last word", async () => {
    const test = await startTestRun(sandbox, { takes: { rest: { tailSilenceSec: 0 } } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(verdicts(result.manifest, "speech.truncation")).toEqual(["pass"]);
  });

  it("rejects a take that is cut off and makes a new one", async () => {
    const test = await startTestRun(sandbox, { takes: { calls: [CUT_SHORT] } });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ capability: "tts" })).toBe(2);
    expect(verdicts(result.manifest, "speech.truncation")).toEqual(["fail", "pass"]);
  });

  it("ends the run with exit 1 when every take is cut off", async () => {
    const test = await startTestRun(sandbox, { takes: { rest: CUT_SHORT } });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.failure).toMatchObject({ stage: "speech", gate: "speech.truncation" });
    expect(test.world.count({ capability: "tts" })).toBe(ATTEMPTS.speech);
    expect(test.world.count({ capability: "video" })).toBe(0);
    expect(await fileExists(`${result.runDir}/final.mp4`)).toBe(false);
  });
});
