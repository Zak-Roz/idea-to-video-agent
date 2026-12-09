/**
 * AC-04. The normalizer and comparison pass a table of cases: punctuation,
 * case, apostrophes, numbers; insertions, deletions, substitutions and
 * contraction changes are detected. SPEC.md, section 7.1.
 */
import { describe, expect, it } from "vitest";
import { loadImplementation } from "../support/implementation.js";

describe("AC-04 normalizer", () => {
  it("turns text into comparable tokens", async () => {
    const { normalizeTranscript } = await loadImplementation();
    expect(normalizeTranscript("Don’t wait — the 3 lanterns are lit, Mara!")).toEqual([
      "don't",
      "wait",
      "the",
      "three",
      "lanterns",
      "are",
      "lit",
      "mara",
    ]);
    expect(normalizeTranscript("21")).toEqual(["twenty", "one"]);
    expect(normalizeTranscript("")).toEqual([]);
    expect(normalizeTranscript(" . , ! ")).toEqual([]);
  });

  it.each([
    ["punctuation and case", "Hello, World!", "hello world"],
    ["curly and straight apostrophes", "Don’t stop.", "don't stop"],
    ["hyphenated words", "A well-known fact", "a well known fact"],
    ["a dash with no spaces around it", "Wait—the tide is in", "wait the tide is in"],
    ["a one-digit number", "I have 3 keys", "i have three keys"],
    ["a two-digit number", "Room 21 is open", "room twenty-one is open"],
    ["a round hundred", "She paid 100 coins", "she paid one hundred coins"],
    ["compatibility characters", "Ｈｅｌｌｏ there", "hello there"],
    ["extra whitespace", "  Too   many\tspaces\n", "too many spaces"],
    [
      "brackets, colons and quotes",
      'Stop! Go? Yes: now; (please) "ok"',
      "stop go yes now please ok",
    ],
    ["accented letters", "The café is open", "THE CAFÉ IS OPEN"],
  ])("treats %s as equal", async (_case, reference, transcript) => {
    const { compareVerbatim } = await loadImplementation();
    expect(compareVerbatim(reference, transcript).equal).toBe(true);
  });

  it.each([
    ["an inserted word", "meet me at midnight", "meet me at the midnight"],
    ["a dropped word", "meet me at midnight", "meet at midnight"],
    ["a substituted word", "meet me at midnight", "meet me at midday"],
    ["an expanded contraction", "don't go", "do not go"],
    ["a contracted phrase", "I will wait", "I'll wait"],
    ["swapped words", "go now then", "now go then"],
    ["a different number", "3 keys", "four keys"],
    ["an empty transcript", "meet me", ""],
    ["extra speech after the line", "meet me", "meet me tonight"],
  ])("detects %s", async (_case, reference, transcript) => {
    const { compareVerbatim } = await loadImplementation();
    expect(compareVerbatim(reference, transcript).equal).toBe(false);
  });

  it("reports the tokens it compared", async () => {
    const { compareVerbatim } = await loadImplementation();
    expect(compareVerbatim("Meet me, Mara.", "meet me mara")).toEqual({
      equal: true,
      referenceTokens: ["meet", "me", "mara"],
      transcriptTokens: ["meet", "me", "mara"],
    });
    expect(compareVerbatim("Meet me", "meet you")).toMatchObject({
      equal: false,
      referenceTokens: ["meet", "me"],
      transcriptTokens: ["meet", "you"],
    });
  });
});
