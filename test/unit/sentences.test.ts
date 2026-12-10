import { describe, expect, it } from "vitest";
import { countSentences, parseIdea } from "../../src/core/text.js";

describe("the idea's sentence limit (SPEC.md, R1)", () => {
  it("accepts one to three sentences", () => {
    expect(parseIdea("A keeper waits.")).toMatchObject({ ok: true });
    expect(parseIdea("A keeper waits. A storm comes! Will the boat return?")).toMatchObject({
      ok: true,
    });
  });

  it("rejects four sentences as invalid input", () => {
    expect(parseIdea("One keeper. Two lamps! Three boats? Four waves.")).toMatchObject({
      ok: false,
      reason: "too_long",
      message: expect.stringMatching(/4 sentences/),
    });
  });

  it("does not count the sentences of the quoted line", () => {
    const idea = 'A keeper warns a sailor. She says "Turn back. Now. The rocks are close!"';
    expect(countSentences(idea)).toBe(2);
    expect(parseIdea(idea)).toMatchObject({ ok: true });
  });

  it("does not end a sentence at an abbreviation, an initial or a decimal point", () => {
    expect(countSentences("Dr. Smith meets J. Doe at St. Mary's at 3.5 p.m. today.")).toBe(1);
  });

  it("counts a last sentence without a full stop", () => {
    expect(countSentences("A keeper waits. A storm comes")).toBe(2);
  });
});
