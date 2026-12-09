/**
 * AC-02. In quoted mode the text received by the speech model is byte-identical
 * to the quoted span, and no model output schema can carry line text.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, LineSchema, ScriptSchema } from "../../src/contracts/index.js";
import {
  gatesNamed,
  readRunFile,
  sha256,
  startTestRun,
  useSandbox,
  verdicts,
} from "../support/run.js";

const sandbox = useSandbox();

// Curly apostrophe, a dash, a digit, a name and an exclamation mark: everything
// a helpful model would be tempted to tidy up.
const LINE = "Don’t wait — the 3 lanterns are lit, Mara!";
const IDEA = `A lighthouse keeper calls down to a late sailor. She says “${LINE}”`;
const REWRITTEN = "Do not wait, the three lanterns are lit, Mara.";

describe("AC-02 a quoted line reaches the speech model unchanged", () => {
  it("the speech model receives the exact bytes of the quoted span", async () => {
    // On its first call the script model tries to hand back its own version of the line.
    const test = await startTestRun(sandbox, { script: { calls: [{ line: REWRITTEN }] } });
    const result = await test.run({ idea: IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const spoken = test.world.select({ capability: "tts" });
    expect(spoken.length).toBeGreaterThanOrEqual(1);
    for (const call of spoken) {
      expect(Buffer.from(call.tts?.text ?? "", "utf8").equals(Buffer.from(LINE, "utf8"))).toBe(
        true,
      );
    }

    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line).toMatchObject({ text: LINE, source: "quoted", sha256: sha256(LINE) });
    expect(result.manifest.line).toEqual(line);
    expect(verdicts(result.manifest, "speech.text_identity")).toContain("pass");
    expect(verdicts(result.manifest, "speech.text_identity")).not.toContain("fail");

    // The script refers to the line by id and holds neither version of its text.
    const script = await readRunFile(result.runDir, "script.json", ScriptSchema);
    expect(script.shots[1].lineId).toBe(line.id);
    const scriptText = JSON.stringify(script);
    expect(scriptText).not.toContain(REWRITTEN);
    expect(scriptText).not.toContain(LINE);
  });

  it("no model is asked for output that has a place for the line", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const modelCalls = test.world.select({ capability: "llm" });
    expect(test.world.count({ task: "script" })).toBeGreaterThanOrEqual(1);
    for (const call of modelCalls) {
      expect(call.llm?.schemaKeys, call.llm?.task).not.toContain("line");
    }
  });

  it("lint findings on a quoted line are warnings and never change it", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    // The digit is a finding, but the line was given by the user.
    const lint = gatesNamed(result.manifest, "script.lint");
    expect(lint.map((gate) => gate.verdict)).toContain("warn");
    expect(lint.map((gate) => gate.verdict)).not.toContain("fail");
    expect(lint.some((gate) => gate.details.includes("3"))).toBe(true);

    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line.text).toBe(LINE);
    expect(join(result.runDir, "line.json")).toContain(result.runId);
  });
});
