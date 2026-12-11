/**
 * Pure text functions: the input rules (SPEC.md, section 3), the
 * pronunciation lint (section 6) and the verbatim normalizer (section 7.1).
 */
import type { LintFinding, ParsedIdea, VerbatimComparison } from "../contracts/index.js";
import { LIMITS } from "../contracts/index.js";

/** A word is a whitespace-separated token with at least one letter or digit. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

const QUOTE_PATTERNS: readonly RegExp[] = [/"([^"]*)"/g, /“([^”]*)”/g, /«([^»]*)»/g];

/** Text of every quoted span, in no particular order. */
function quotedSpans(idea: string): string[] {
  const spans: string[] = [];
  for (const pattern of QUOTE_PATTERNS) {
    for (const match of idea.matchAll(pattern)) spans.push(match[1] ?? "");
  }
  return spans;
}

function hasNonLatinLetters(text: string): boolean {
  for (const char of text) {
    if (/\p{L}/u.test(char) && !/\p{Script=Latin}/u.test(char)) return true;
  }
  return false;
}

/** SPEC.md, R1: an idea of 1 to 3 sentences. `LIMITS` has no entry for it. */
const IDEA_MAX_SENTENCES = 3;

/** Words that end in a full stop without ending a sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  "mr",
  "mrs",
  "ms",
  "dr",
  "st",
  "mt",
  "jr",
  "sr",
  "prof",
  "capt",
  "lt",
  "sgt",
  "gen",
  "col",
  "vs",
  "etc",
  "e.g",
  "i.e",
  "no",
  "approx",
  "a.m",
  "p.m",
]);

/**
 * Sentences in the idea outside its quoted span: the line has its own limit
 * of words and may itself hold several sentences. A sentence ends at a run of
 * `.`, `!`, `?` or `…` followed by a space or the end of the text, unless the
 * word before it is a known abbreviation or a single initial.
 */
export function countSentences(idea: string): number {
  let text = idea;
  for (const pattern of QUOTE_PATTERNS) text = text.replace(pattern, " QUOTE ");
  let count = 0;
  let pending = false;
  for (const match of text.matchAll(/(\S+)(\s+|$)/g)) {
    const token = match[1] ?? "";
    if (/[\p{L}\p{N}]/u.test(token)) pending = true;
    const ending = /^(.*?)[.!?…]+["')\]]*$/u.exec(token);
    if (ending === null || !pending) continue;
    const word = (ending[1] ?? "").replace(/^["'([]+/u, "").toLowerCase();
    const abbreviated = token.endsWith(".") && (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word));
    if (abbreviated) continue;
    count += 1;
    pending = false;
  }
  return pending ? count + 1 : count;
}

export function parseIdea(idea: string): ParsedIdea {
  if (idea.trim() === "") {
    return {
      ok: false,
      reason: "empty",
      message: "The idea is empty. Describe it in 1 to 3 sentences.",
    };
  }
  if (idea.length > LIMITS.ideaMaxChars) {
    return {
      ok: false,
      reason: "too_long",
      message: `The idea has ${idea.length} characters; at most ${LIMITS.ideaMaxChars} are allowed.`,
    };
  }
  if (hasNonLatinLetters(idea)) {
    return {
      ok: false,
      reason: "not_english",
      message: "The idea contains letters outside the Latin script; only English is supported.",
    };
  }
  const spans = quotedSpans(idea);
  if (spans.length > 1) {
    return {
      ok: false,
      reason: "multiple_quotes",
      message: `The idea has ${spans.length} quoted spans. Quote exactly one line, or none to have the line written for you.`,
    };
  }
  const sentences = countSentences(idea);
  if (sentences > IDEA_MAX_SENTENCES) {
    return {
      ok: false,
      reason: "too_long",
      message: `The idea has ${sentences} sentences; describe it in 1 to ${IDEA_MAX_SENTENCES}.`,
    };
  }
  const line = spans[0];
  if (line === undefined) return { ok: true, idea, quotedLine: null };

  const words = countWords(line);
  if (words < LIMITS.lineMinWords) {
    return { ok: false, reason: "line_empty", message: "The quoted line has no words." };
  }
  if (words > LIMITS.lineMaxWords) {
    return {
      ok: false,
      reason: "line_too_long",
      message: `The quoted line has ${words} words; at most ${LIMITS.lineMaxWords} are allowed.`,
    };
  }
  return { ok: true, idea, quotedLine: line };
}

/**
 * English words whose stress or sound depends on their meaning. A speech model
 * has to guess which one is meant, so a generated line avoids them.
 */
const HETERONYMS: ReadonlySet<string> = new Set([
  "abuse",
  "address",
  "alternate",
  "attribute",
  "bass",
  "bow",
  "bows",
  "close",
  "combine",
  "compact",
  "compound",
  "conduct",
  "conflict",
  "console",
  "content",
  "contest",
  "contract",
  "converse",
  "convert",
  "convict",
  "decrease",
  "defect",
  "delegate",
  "deliberate",
  "desert",
  "digest",
  "does",
  "dove",
  "entrance",
  "estimate",
  "excuse",
  "export",
  "extract",
  "graduate",
  "house",
  "import",
  "increase",
  "insult",
  "invalid",
  "lead",
  "leads",
  "live",
  "lives",
  "minute",
  "moderate",
  "object",
  "objects",
  "perfect",
  "permit",
  "polish",
  "present",
  "presents",
  "produce",
  "progress",
  "project",
  "projects",
  "protest",
  "read",
  "rebel",
  "record",
  "records",
  "refund",
  "refuse",
  "reject",
  "resume",
  "row",
  "separate",
  "sewer",
  "sow",
  "subject",
  "suspect",
  "survey",
  "tear",
  "tears",
  "transport",
  "upset",
  "use",
  "wind",
  "winds",
  "wound",
]);

const SYMBOLS = /[%$&@#+=*/\\<>~^|€£¥§©®™°]/u;

export function lintPronunciation(text: string): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const raw of text.split(/\s+/)) {
    const token = raw.replace(
      /^[^\p{L}\p{N}%$&@#+=*/\\<>~^|€£¥§©®™°]+|[^\p{L}\p{N}%$&@#+=*/\\<>~^|€£¥§©®™°]+$/gu,
      "",
    );
    if (token === "") continue;
    if (/\p{N}/u.test(token)) findings.push({ kind: "digit", token });
    if (SYMBOLS.test(token)) findings.push({ kind: "symbol", token });
    const letters = token.replace(/[^\p{L}.]/gu, "");
    if (/^\p{Lu}{2,}$/u.test(letters) || /^(?:\p{Lu}\.){2,}$/u.test(letters)) {
      findings.push({ kind: "abbreviation", token });
    }
    const word = token
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^\p{L}']/gu, "");
    if (HETERONYMS.has(word)) findings.push({ kind: "heteronym", token });
  }
  return findings;
}

export function describeFindings(findings: readonly LintFinding[]): string {
  return findings.map((finding) => `${finding.kind} "${finding.token}"`).join(", ");
}

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: readonly [number, string][] = [
  [1_000_000_000, "billion"],
  [1_000_000, "million"],
  [1_000, "thousand"],
];

function belowThousand(n: number): string[] {
  const words: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds > 0) words.push(ONES[hundreds] ?? "", "hundred");
  if (rest > 0 && rest < 20) words.push(ONES[rest] ?? "");
  if (rest >= 20) {
    words.push(TENS[Math.floor(rest / 10)] ?? "");
    if (rest % 10 > 0) words.push(ONES[rest % 10] ?? "");
  }
  return words;
}

/** Cardinal words of a string of digits; digit by digit when that is how it is read. */
export function integerToWords(digits: string): string[] {
  if ((digits.length > 1 && digits.startsWith("0")) || digits.length > 12) {
    return [...digits].map((digit) => ONES[Number(digit)] ?? digit);
  }
  let n = Number(digits);
  if (n === 0) return ["zero"];
  const words: string[] = [];
  for (const [size, name] of SCALES) {
    if (n >= size) {
      words.push(...belowThousand(Math.floor(n / size)), name);
      n %= size;
    }
  }
  words.push(...belowThousand(n));
  return words;
}

const ORDINAL_EXCEPTIONS: Readonly<Record<string, string>> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

function ordinalWords(digits: string): string[] {
  const words = integerToWords(digits);
  const last = words.pop() ?? "";
  const ordinal =
    ORDINAL_EXCEPTIONS[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return [...words, ordinal];
}

export function normalizeTranscript(text: string): string[] {
  let s = text.normalize("NFKC").toLowerCase();
  s = s.replace(/[’‘`´ʼʹ′]/g, "'");
  // Thousands separators: "1,000" is one number.
  s = s.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  s = s.replace(/[\p{Pd}−]/gu, " ");
  s = s.replace(
    /(\d+)(?:st|nd|rd|th)\b/g,
    (_m, digits: string) => ` ${ordinalWords(digits).join(" ")} `,
  );
  s = s.replace(
    /(\d+)\.(\d+)/g,
    (_m, whole: string, fraction: string) =>
      ` ${integerToWords(whole).join(" ")} point ${[...fraction].map((d) => ONES[Number(d)] ?? d).join(" ")} `,
  );
  s = s.replace(/\d+/g, (digits) => ` ${integerToWords(digits).join(" ")} `);
  s = s.replace(/[^\p{L}\p{M}\p{N}'\s]/gu, " ");
  return s
    .split(/\s+/)
    .map((token) => token.replace(/^'+|'+$/g, ""))
    .filter((token) => token !== "");
}

/**
 * Sound notes (SPEC.md, section 7.1, v0.7): text in square or round brackets
 * or between asterisks, in a recognizer's transcript. Returns, per character
 * of `text`, whether it is part of such a note. An unclosed bracket or a lone
 * asterisk opens no note.
 */
function soundNoteMask(text: string): boolean[] {
  const mask: boolean[] = Array.from({ length: text.length }, () => false);
  for (const pattern of [/\[[^\]]*\]/g, /\([^)]*\)/g, /\*[^*]*\*/g]) {
    for (const match of text.matchAll(pattern)) {
      const from = match.index ?? 0;
      for (let i = from; i < from + match[0].length; i += 1) mask[i] = true;
    }
  }
  return mask;
}

const HAS_WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * A recognizer's transcript without its notes about sounds; what is left is
 * what it heard as words. Only ever applied to a transcript, never to the line.
 */
export function withoutSoundNotes(transcript: string): string {
  const mask = soundNoteMask(transcript);
  const kept = [...transcript].map((char, index) => (mask[index] ? " " : char)).join("");
  return kept
    .split(/\s+/)
    .filter((token) => HAS_WORD_CHAR.test(token))
    .join(" ");
}

/**
 * The same rule on a recognizer's word timings: a word that lies inside a
 * note, or has no letter or digit, is dropped. Notes may span several words.
 */
export function wordsWithoutSoundNotes<W extends { text: string }>(words: readonly W[]): W[] {
  const offsets: number[] = [];
  let joined = "";
  for (const word of words) {
    if (joined !== "") joined += " ";
    offsets.push(joined.length);
    joined += word.text;
  }
  const mask = soundNoteMask(joined);
  return words.filter((word, index) => {
    const from = offsets[index] ?? 0;
    for (let i = 0; i < word.text.length; i += 1) {
      const char = word.text[i] ?? "";
      if (!mask[from + i] && HAS_WORD_CHAR.test(char)) return true;
    }
    return false;
  });
}

/**
 * Compares the line with a recognizer's transcript. The transcript's sound
 * notes are removed first; the line is taken as it is.
 */
export function compareVerbatim(reference: string, transcript: string): VerbatimComparison {
  const referenceTokens = normalizeTranscript(reference);
  const transcriptTokens = normalizeTranscript(withoutSoundNotes(transcript));
  const equal =
    referenceTokens.length === transcriptTokens.length &&
    referenceTokens.every((token, index) => token === transcriptTokens[index]);
  return { equal, referenceTokens, transcriptTokens };
}
