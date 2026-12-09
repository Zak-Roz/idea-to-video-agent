/**
 * AC-01. Line extraction handles each quote style, no quotes, and rejects more
 * than one quoted span with exit 2. Covers the input rules of SPEC.md, section 3.
 */
import { describe, expect, it } from "vitest";
import { EXIT, LIMITS } from "../../src/contracts/index.js";
import { lineOfWords } from "../support/ideas.js";
import { loadImplementation } from "../support/implementation.js";
import { fileExists, gatesNamed, readManifest, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

describe("AC-01 line extraction", () => {
  it.each([
    ["straight double quotes", 'She says "Meet me at dawn" and leaves.'],
    ["curly double quotes", "She says “Meet me at dawn” and leaves."],
    ["guillemets", "She says «Meet me at dawn» and leaves."],
  ])("%s mark the line", async (_style, idea) => {
    const { parseIdea } = await loadImplementation();
    expect(parseIdea(idea)).toEqual({ ok: true, idea, quotedLine: "Meet me at dawn" });
  });

  it("keeps the quoted text exactly as written", async () => {
    const { parseIdea } = await loadImplementation();
    const line = "Don’t wait — the 3 lanterns are lit, Mara!";
    const parsed = parseIdea(`A keeper calls down from the gallery: “${line}”`);
    expect(parsed).toMatchObject({ ok: true, quotedLine: line });
  });

  it("an idea with no quotes has no line yet", async () => {
    const { parseIdea } = await loadImplementation();
    const idea = "A lighthouse keeper warns a late sailor as a storm rolls in.";
    expect(parseIdea(idea)).toEqual({ ok: true, idea, quotedLine: null });
  });

  it("single quotes and apostrophes are not delimiters", async () => {
    const { parseIdea } = await loadImplementation();
    const parsed = parseIdea("A sailor who can't sleep says 'hello' to the keeper's dog.");
    expect(parsed).toMatchObject({ ok: true, quotedLine: null });
  });

  it.each([
    ["two spans of one style", 'She says "Meet me" and he answers "Never".'],
    ["two spans of different styles", 'She says "Meet me" and he answers «Never».'],
  ])("rejects %s", async (_case, idea) => {
    const { parseIdea } = await loadImplementation();
    expect(parseIdea(idea)).toMatchObject({
      ok: false,
      reason: "multiple_quotes",
      message: expect.stringMatching(/one/i),
    });
  });

  it("rejects an empty idea", async () => {
    const { parseIdea } = await loadImplementation();
    expect(parseIdea("")).toMatchObject({ ok: false, reason: "empty" });
    expect(parseIdea("  \n\t ")).toMatchObject({ ok: false, reason: "empty" });
  });

  it("accepts an idea of the maximum length and rejects a longer one", async () => {
    const { parseIdea } = await loadImplementation();
    const atLimit = "waves "
      .repeat(LIMITS.ideaMaxChars / 6)
      .trimEnd()
      .padEnd(LIMITS.ideaMaxChars, "s");
    expect(atLimit).toHaveLength(LIMITS.ideaMaxChars);
    expect(parseIdea(atLimit)).toMatchObject({ ok: true });
    expect(parseIdea(`${atLimit}s`)).toMatchObject({ ok: false, reason: "too_long" });
  });

  it("accepts a line of the maximum length and rejects a longer one", async () => {
    const { parseIdea } = await loadImplementation();
    const longest = lineOfWords(LIMITS.lineMaxWords);
    expect(parseIdea(`She says "${longest}"`)).toMatchObject({ ok: true, quotedLine: longest });
    expect(parseIdea(`She says "${lineOfWords(LIMITS.lineMaxWords + 1)}"`)).toMatchObject({
      ok: false,
      reason: "line_too_long",
    });
  });

  it("rejects a quoted span with no words", async () => {
    const { parseIdea } = await loadImplementation();
    expect(parseIdea('She says "" and leaves.')).toMatchObject({ ok: false, reason: "line_empty" });
    expect(parseIdea('She says " … " and leaves.')).toMatchObject({
      ok: false,
      reason: "line_empty",
    });
  });

  it("rejects an idea that is not in English", async () => {
    const { parseIdea } = await loadImplementation();
    const parsed = parseIdea("Доглядачка маяка попереджає моряка про шторм.");
    expect(parsed).toMatchObject({ ok: false, reason: "not_english" });
  });

  it("a rejected idea ends the run with exit 2 before any model is called", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: 'She says "Meet me" and he answers "Never".' });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toMatch(/one/i);
    expect(result.manifest.status).toBe("invalid_input");
    expect(result.manifest.failure).toMatchObject({ gate: "intake.input", resumeCommand: null });
    expect(test.world.calls).toEqual([]);

    const onDisk = await readManifest(result.runDir);
    expect(onDisk.status).toBe("invalid_input");
    expect(gatesNamed(onDisk, "intake.input").map((gate) => gate.verdict)).toEqual(["fail"]);
    expect(await fileExists(`${result.runDir}/final.mp4`)).toBe(false);
  });
});
