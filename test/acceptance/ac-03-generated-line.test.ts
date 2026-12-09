/**
 * AC-03. In generated mode the line is frozen after the script gate, and a lint
 * finding causes regeneration, at most 3 attempts.
 */
import { describe, expect, it } from "vitest";
import { ATTEMPTS, EXIT, LineSchema } from "../../src/contracts/index.js";
import { DEFAULT_GENERATED_LINE } from "../fakes/world.js";
import { GENERATED_IDEA, MISHEARD } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import {
  fileExists,
  readRunFile,
  sha256,
  startTestRun,
  useSandbox,
  verdicts,
} from "../support/run.js";

const sandbox = useSandbox();
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;

// A heteronym twice ("read", "record") and a digit.
const RISKY_LINE = "I will read the record 3 times before the tide comes in";

describe("AC-03 a generated line", () => {
  it("is taken from the script model and spoken as written", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: GENERATED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const scriptCalls = test.world.select({ task: "script" });
    expect(scriptCalls).toHaveLength(1);
    expect(scriptCalls[0]?.llm?.schemaKeys).toContain("line");

    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line).toMatchObject({
      text: DEFAULT_GENERATED_LINE,
      source: "generated",
      sha256: sha256(DEFAULT_GENERATED_LINE),
    });
    expect(test.world.select({ capability: "tts" }).map((call) => call.tts?.text)).toEqual([
      DEFAULT_GENERATED_LINE,
    ]);
  });

  it("is regenerated when the pronunciation lint has findings, with the findings fed back", async () => {
    const test = await startTestRun(sandbox, { generatedLines: [RISKY_LINE] });
    const result = await test.run({ idea: GENERATED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const scriptCalls = test.world.select({ task: "script" });
    expect(scriptCalls).toHaveLength(2);
    expect(scriptCalls[1]?.llm?.prompt).toMatch(/record/i);
    expect(verdicts(result.manifest, "script.lint")).toEqual(["fail", "pass"]);

    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line.text).toBe(DEFAULT_GENERATED_LINE);
    expect(test.world.select({ capability: "tts" }).map((call) => call.tts?.text)).toEqual([
      DEFAULT_GENERATED_LINE,
    ]);
  });

  it("is regenerated when it is shorter than a generated line may be", async () => {
    const test = await startTestRun(sandbox, { generatedLines: ["Run now, Mara"] });
    const result = await test.run({ idea: GENERATED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ task: "script" })).toBe(2);
    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line.text).toBe(DEFAULT_GENERATED_LINE);
  });

  it("ends the run with exit 1 when three scripts in a row fail the lint", async () => {
    const test = await startTestRun(sandbox, {
      generatedLines: [
        RISKY_LINE,
        "We present the record at 9",
        "Lead them to the live content now, please",
      ],
    });
    const result = await test.run({ idea: GENERATED_IDEA });

    expect(result.exitCode).toBe(EXIT.gateFailed);
    expect(result.manifest.status).toBe("failed");
    expect(result.manifest.failure).toMatchObject({ stage: "script", gate: "script.lint" });
    expect(test.world.count({ task: "script" })).toBe(ATTEMPTS.script);
    expect(test.world.count({ capability: "tts" })).toBe(0);
    expect(await fileExists(`${result.runDir}/final.mp4`)).toBe(false);
  });

  it("is frozen once the script gate has passed: a failed take does not reopen the script", async () => {
    const test = await startTestRun(sandbox, {
      mishear: [
        { model: RECOGNIZER_A, take: 1, text: MISHEARD },
        { model: RECOGNIZER_B, take: 1, text: MISHEARD },
      ],
    });
    const result = await test.run({ idea: GENERATED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(test.world.count({ task: "script" })).toBe(1);
    expect(test.world.select({ capability: "tts" }).map((call) => call.tts?.text)).toEqual([
      DEFAULT_GENERATED_LINE,
      DEFAULT_GENERATED_LINE,
    ]);
    const line = await readRunFile(result.runDir, "line.json", LineSchema);
    expect(line.text).toBe(DEFAULT_GENERATED_LINE);
  });
});
