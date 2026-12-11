/**
 * The verbatim rule of SPEC.md, section 7.1, shared by the speech stage and the
 * final-file gate: two recognizers, and a third only when exactly one of the
 * two matches. Recognizers get the audio and nothing else.
 */
import type { ModelConfig, StageName, Transcript } from "../contracts/index.js";
import type { Services } from "./services.js";
import { compareVerbatim, wordsWithoutSoundNotes } from "./text.js";

export interface VerbatimVerdict {
  passed: boolean;
  transcripts: Transcript[];
  /** Transcripts whose tokens equal the reference. */
  matching: Transcript[];
  details: string;
}

export async function checkVerbatim(
  services: Services,
  stage: StageName,
  models: ModelConfig,
  audioPath: string,
  reference: string,
): Promise<VerbatimVerdict> {
  const transcripts: Transcript[] = [];
  const matching: Transcript[] = [];
  const notes: string[] = [];

  const listen = async (model: string): Promise<boolean> => {
    const response = await services.stt(stage, { model, audioPath });
    // Word timings without the recognizer's notes about sounds (SPEC.md,
    // section 7.1): a note is not a word, nor where speech starts.
    const transcript: Transcript = {
      model,
      text: response.text,
      words: wordsWithoutSoundNotes(response.words),
    };
    transcripts.push(transcript);
    const comparison = compareVerbatim(reference, response.text);
    if (comparison.equal) {
      matching.push(transcript);
      notes.push(`${model}: match`);
    } else {
      notes.push(`${model}: heard "${comparison.transcriptTokens.join(" ")}"`);
    }
    return comparison.equal;
  };

  const [first, second] = models.recognizers;
  const a = await listen(first);
  const b = await listen(second);
  let passed = a && b;
  if (a !== b) {
    passed = await listen(models.recognizerTieBreak);
  } else if (!a) {
    notes.push("neither recognizer matched, so two of three cannot be reached");
  }
  return {
    passed,
    transcripts,
    matching,
    details: `${passed ? "pass" : "fail"} (${matching.length} of ${transcripts.length} match): ${notes.join("; ")}`,
  };
}

/** First and last recognized word times over a set of transcripts, or null if none. */
export function speechSpan(
  transcripts: readonly Transcript[],
): { startSec: number; endSec: number } | null {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const transcript of transcripts) {
    for (const word of transcript.words) {
      start = Math.min(start, word.startSec);
      end = Math.max(end, word.endSec);
    }
  }
  return Number.isFinite(start) ? { startSec: start, endSec: end } : null;
}
