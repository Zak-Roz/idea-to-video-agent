/**
 * AC-04. The normalizer and comparison pass a table of cases: punctuation,
 * case, apostrophes, numbers; insertions, deletions, substitutions and
 * contraction changes are detected; a recognizer's notes about sounds are
 * not words. SPEC.md, section 7.1.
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

  // What real recognizers wrote around a line spoken over scene sound.
  it.each([
    ["a tag in square brackets", "[gentle music] Meet me at midnight"],
    ["a stage direction between asterisks", "*Sigh* Meet me at midnight."],
    ["a note in round brackets", "(laughs) Meet me at midnight"],
    ["music notes", "♪ ♪ Meet me at midnight."],
    [
      "a note of several words, after the line",
      "meet me at midnight [door closes in the distance]",
    ],
    ["notes on both sides", "[noise] Meet me at midnight *sigh*"],
  ])("does not count %s as words", async (_case, transcript) => {
    const { compareVerbatim } = await loadImplementation();
    const compared = compareVerbatim("Meet me at midnight", transcript);
    expect(compared.equal).toBe(true);
    expect(compared.transcriptTokens).toEqual(["meet", "me", "at", "midnight"]);
  });

  it.each([
    ["a word the recognizer made up for a sound", "Bye. Meet me at midnight"],
    ["the same sound written as plain words", "gentle music meet me at midnight"],
    ["a sigh written as a word", "Sigh. Meet me at midnight"],
  ])("still counts %s", async (_case, transcript) => {
    const { compareVerbatim } = await loadImplementation();
    expect(compareVerbatim("Meet me at midnight", transcript).equal).toBe(false);
  });

  it("leaves brackets and asterisks in the line itself alone", async () => {
    const { compareVerbatim } = await loadImplementation();
    // The line is never changed: its bracketed words are words that are spoken.
    expect(compareVerbatim("Stop (please) now", "stop please now").equal).toBe(true);
    expect(compareVerbatim("Stop (please) now", "stop now").equal).toBe(false);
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
