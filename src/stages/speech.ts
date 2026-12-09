/**
 * Stage 3, speech (SPEC.md, sections 6, 7.1, 7.2 and 8). The text sent to the
 * speech model is `Line.text` itself, checked against `Line.sha256` before
 * every call. Hard gates: length, verbatim, truncation. Soft: pronunciation.
 */
import type {
  GateName,
  GateResult,
  Line,
  MediaRef,
  Script,
  SpeechTake,
} from "../contracts/index.js";
import { ATTEMPTS, LIMITS, PronunciationJudgeSchema, ProviderError } from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import { sha256 } from "../core/hash.js";
import { padTake, probe } from "../core/media.js";
import type { RunContext } from "../core/run-context.js";
import { describeFindings, lintPronunciation } from "../core/text.js";
import { checkVerbatim, speechSpan } from "../core/verbatim.js";

export function safeName(model: string): string {
  return model.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export function chooseVoices(script: Script, voices: readonly string[]): [string, string] {
  const primary = voices.includes(script.character.voice)
    ? script.character.voice
    : (voices[0] ?? script.character.voice);
  const alternate = voices.find((voice) => voice !== primary) ?? primary;
  return [primary, alternate];
}

export interface SpeechResult {
  take: SpeechTake;
  artifacts: MediaRef[];
}

async function judgePronunciation(
  ctx: RunContext,
  line: Line,
  takePath: string,
  attempt: number,
): Promise<{ answer: "yes" | "no" | "unsure"; details: string }> {
  const findings = lintPronunciation(line.text);
  const prompt = [
    "Listen to the recording. The speaker reads this line:",
    line.text,
    "",
    findings.length > 0
      ? `Words to listen to closely: ${describeFindings(findings)}.`
      : "No words were flagged in advance.",
    "",
    "Is any word mispronounced or stressed wrongly? Answer anyWordMispronounced with yes,",
    "no or unsure; list the words in question and say what is wrong in notes.",
  ].join("\n");
  try {
    const raw = await ctx.services.llm(
      "speech",
      {
        task: "pronunciation_judge",
        model: ctx.models.judge,
        prompt,
        schema: PronunciationJudgeSchema,
        media: [{ kind: "audio", path: takePath }],
      },
      attempt,
    );
    const parsed = PronunciationJudgeSchema.safeParse(raw);
    if (!parsed.success) {
      return { answer: "unsure", details: "the judge's answer did not match its schema" };
    }
    const { anyWordMispronounced, words, notes } = parsed.data;
    const listed = words.length > 0 ? ` words: ${words.join(", ")}.` : "";
    return {
      answer: anyWordMispronounced,
      details: `judge answered ${anyWordMispronounced}.${listed}${notes ? ` ${notes}` : ""}`,
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return { answer: "unsure", details: `the judge could not be asked: ${error.message}` };
  }
}

export async function speechStage(
  ctx: RunContext,
  line: Line,
  script: Script,
): Promise<SpeechResult> {
  const [primaryVoice, alternateVoice] = chooseVoices(script, ctx.models.voices);
  const artifacts: MediaRef[] = [];
  let pronunciationRetryUsed = false;
  /** A take that passed every hard gate but drew a pronunciation complaint. */
  let complainedTake: SpeechTake | null = null;
  let lastGate: GateName | null = null;
  let lastProblem = "no take was produced";

  for (let attempt = 1; attempt <= ATTEMPTS.speech; attempt += 1) {
    ctx.attempt("speech", attempt);
    const gate = (
      name: GateName,
      verdict: GateResult["verdict"],
      details: string,
      evidence: string[],
      hard = true,
    ): void => {
      ctx.gate({ gate: name, stage: "speech", attempt, hard, verdict, details, evidence });
    };

    // The line goes to the speech model exactly as stored, and the check is recorded.
    const text = line.text;
    const identical = sha256(text) === line.sha256;
    gate(
      "speech.text_identity",
      identical ? "pass" : "fail",
      identical
        ? `SHA-256 of the text sent equals Line.sha256 (${line.sha256})`
        : "the text sent differs from the line",
      ["line.json"],
    );
    if (!identical) {
      throw new StageFailure({
        stage: "speech",
        gate: "speech.text_identity",
        message: "The text for the speech model is not the line.",
      });
    }

    const voice = attempt >= 3 ? alternateVoice : primaryVoice;
    let response: Awaited<ReturnType<typeof ctx.services.tts>>;
    try {
      response = await ctx.services.tts("speech", {
        model: ctx.models.speech,
        voice,
        text,
        attempt,
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      lastProblem = `the speech model failed: ${error.message}`;
      continue;
    }

    const takeRel = `speech/take-${attempt}.${response.format}`;
    const paddedRel = `speech/take-${attempt}.padded.wav`;
    const audio = await ctx.media(takeRel, ctx.models.speech, response.audio);
    await padTake(
      ctx.tools,
      ctx.abs(takeRel),
      ctx.abs(paddedRel),
      LIMITS.leadInSec,
      LIMITS.tailSec,
    );
    const paddedAudio = await ctx.media(paddedRel, "ffmpeg");
    artifacts.push(audio, paddedAudio);
    const speechSec = (await probe(ctx.tools, ctx.abs(takeRel))).durationSec;
    const paddedSec = (await probe(ctx.tools, ctx.abs(paddedRel))).durationSec;

    const fits = paddedSec <= LIMITS.maxPaddedSec;
    gate(
      "speech.length",
      fits ? "pass" : "fail",
      `padded take is ${paddedSec.toFixed(2)} s; the limit is ${LIMITS.maxPaddedSec} s`,
      [paddedRel],
    );
    if (!fits) {
      // The same words would be just as long in a new take: the input cannot work.
      throw new StageFailure({
        stage: "speech",
        gate: "speech.length",
        message:
          `The line takes ${paddedSec.toFixed(1)} s to say with padding, more than the ` +
          `${LIMITS.maxPaddedSec} s that fit in a 30 s video. Use a shorter line.`,
        invalid: true,
      });
    }

    const verbatim = await checkVerbatim(
      ctx.services,
      "speech",
      ctx.models,
      ctx.abs(takeRel),
      line.text,
    );
    const transcriptFiles: string[] = [];
    for (const transcript of verbatim.transcripts) {
      const rel = `speech/take-${attempt}.${safeName(transcript.model)}.json`;
      await ctx.writeJson(rel, transcript);
      transcriptFiles.push(rel);
    }
    gate("speech.verbatim", verbatim.passed ? "pass" : "fail", verbatim.details, [
      takeRel,
      ...transcriptFiles,
    ]);

    const span = speechSpan(verbatim.transcripts);
    const marginSec = span === null ? null : speechSec - span.endSec;
    const complete = marginSec !== null && marginSec >= LIMITS.truncationMarginSec - 1e-6;
    gate(
      "speech.truncation",
      complete ? "pass" : "fail",
      marginSec === null
        ? "no words were recognized"
        : `last word ends ${marginSec.toFixed(3)} s before the end of the take; ` +
            `at least ${LIMITS.truncationMarginSec} s is required`,
      [takeRel, ...transcriptFiles],
    );

    if (!verbatim.passed || !complete) {
      lastGate = verbatim.passed ? "speech.truncation" : "speech.verbatim";
      lastProblem = verbatim.passed
        ? "the take is cut off after its last word"
        : "the recognizers did not hear the line word for word";
      continue;
    }

    const judged = await judgePronunciation(ctx, line, ctx.abs(takeRel), attempt);
    const take: SpeechTake = {
      attempt,
      audio,
      paddedAudio,
      speechSec,
      paddedSec,
      voice,
      transcripts: verbatim.transcripts,
    };
    if (judged.answer === "no") {
      gate("speech.pronunciation", "pass", judged.details, [takeRel], false);
      return { take, artifacts };
    }
    if (judged.answer === "unsure") {
      gate("speech.pronunciation", "warn", judged.details, [takeRel], false);
      return { take, artifacts };
    }
    if (!pronunciationRetryUsed && attempt < ATTEMPTS.speech) {
      pronunciationRetryUsed = true;
      complainedTake = take;
      gate(
        "speech.pronunciation",
        "fail",
        `${judged.details} A new take is made.`,
        [takeRel],
        false,
      );
      continue;
    }
    // The check is soft: one new take at most, then the complaint stays on record.
    gate(
      "speech.pronunciation",
      "warn",
      `${judged.details} Kept: the one new take this check may ask for was already made.`,
      [takeRel],
      false,
    );
    return { take, artifacts };
  }

  if (complainedTake !== null) {
    // The new take failed a hard gate; the soft check must not fail the run.
    ctx.gate({
      gate: "speech.pronunciation",
      stage: "speech",
      attempt: complainedTake.attempt,
      hard: false,
      verdict: "warn",
      details: `Kept take ${complainedTake.attempt} despite the judge's complaint: later takes failed a hard gate.`,
      evidence: [complainedTake.audio.path],
    });
    return { take: complainedTake, artifacts };
  }

  throw new StageFailure({
    stage: "speech",
    gate: lastGate,
    message: `No take passed after ${ATTEMPTS.speech} attempts: ${lastProblem}.`,
  });
}
