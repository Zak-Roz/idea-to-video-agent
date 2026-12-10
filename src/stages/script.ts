/**
 * Stage 2, script (SPEC.md, sections 4 and 6). In quoted mode the requested
 * schema has no field for the line; in generated mode `line` is the only one,
 * and its value is frozen once the script passes its gates.
 */
import type { z } from "zod";
import type { GateName, Line, ModelConfig, Script } from "../contracts/index.js";
import {
  ATTEMPTS,
  LIMITS,
  ProviderError,
  type ScriptOutputGenerated,
  ScriptOutputGeneratedSchema,
  type ScriptOutputQuoted,
  ScriptOutputQuotedSchema,
} from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import type { RunContext } from "../core/run-context.js";
import { countWords, describeFindings, lintPronunciation } from "../core/text.js";
import { makeLine } from "./intake.js";

type VoiceConfig = ModelConfig["voices"];

export const SHOT_IDS = { establishing: "establishing", dialogue: "dialogue" } as const;

const SYSTEM = [
  "You plan a vertical (9:16) video of 8 to 30 seconds with exactly two shots:",
  "1. establishing: a silent shot of 3 to 8 seconds that sets the scene;",
  "2. dialogue: one character looks into the camera and speaks one line, face fully visible.",
  "Describe one character, one setting and one visual style that both shots share.",
  "Never write captions, on-screen text, logos or interface elements into any description.",
  "Answer only with the JSON object the schema asks for.",
].join("\n");

function scriptPrompt(idea: string, line: Line | null, feedback: string[]): string {
  const parts = [`Idea: ${idea}`, ""];
  if (line !== null) {
    parts.push(
      "The character's line is fixed and is handled separately. Do not quote it or",
      "paraphrase it in any field; describe only how it is delivered.",
    );
  } else {
    parts.push(
      `Write the character's line in the field "line": plain English, ` +
        `${LIMITS.generatedLineMinWords} to ${LIMITS.generatedLineMaxWords} words, spoken in one breath.`,
      "It must contain no digits, no symbols (such as %, $, &), no all-caps abbreviations,",
      "and no words whose pronunciation depends on meaning (such as record, present, lead,",
      "read, live, content, close, wind, tear).",
    );
  }
  parts.push(
    "",
    'In "character.voiceKind" say which kind of voice suits the character as described:',
    '"female" or "male".',
  );
  if (feedback.length > 0) {
    parts.push("", "The previous answer was rejected. Fix these problems:");
    for (const item of feedback) parts.push(`- ${item}`);
  }
  return parts.join("\n");
}

function schemaIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

function toScript(output: ScriptOutputQuoted, lineId: string, voices: VoiceConfig): Script {
  const voiceKind = output.character.voiceKind;
  return {
    logline: output.logline,
    character: {
      description: output.character.description,
      voiceKind,
      voice: voices[voiceKind][0],
    },
    setting: output.setting,
    style: output.style,
    shots: [
      {
        id: SHOT_IDS.establishing,
        kind: "establishing",
        action: output.establishing.action,
        camera: output.establishing.camera,
      },
      {
        id: SHOT_IDS.dialogue,
        kind: "dialogue",
        action: output.dialogue.action,
        camera: output.dialogue.camera,
        emotion: output.dialogue.emotion,
        lineId,
      },
    ],
  };
}

export interface ScriptResult {
  script: Script;
  line: Line;
}

export async function scriptStage(
  ctx: RunContext,
  idea: string,
  quotedLine: Line | null,
): Promise<ScriptResult> {
  const generated = quotedLine === null;
  const schema = generated ? ScriptOutputGeneratedSchema : ScriptOutputQuotedSchema;
  const voices = ctx.models.voices;
  const feedback: string[] = [];
  let lastGate: GateName | null = null;
  let lastProblem = "no script was produced";

  const allowed = ctx.allowed(ATTEMPTS.script);
  for (let attempt = 1; attempt <= allowed; attempt += 1) {
    ctx.attempt("script", attempt);
    let raw: unknown;
    try {
      raw = await ctx.services.llm(
        "script",
        {
          task: "script",
          model: ctx.models.script,
          system: SYSTEM,
          prompt: scriptPrompt(idea, quotedLine, feedback),
          schema,
        },
        attempt,
      );
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      lastProblem = `the script model failed: ${error.message}`;
      continue;
    }

    const gate = (name: GateName, verdict: "pass" | "fail" | "warn", details: string): void => {
      ctx.gate({
        gate: name,
        stage: "script",
        attempt,
        hard: true,
        verdict,
        details,
        evidence: [],
      });
    };

    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issues = schemaIssues(parsed.error);
      gate("script.schema", "fail", issues);
      feedback.splice(0, feedback.length, `The JSON did not match the schema: ${issues}`);
      lastGate = "script.schema";
      lastProblem = `the script did not match its schema: ${issues}`;
      continue;
    }

    if (generated) {
      const text = (parsed.data as ScriptOutputGenerated).line;
      const words = countWords(text);
      if (words < LIMITS.generatedLineMinWords || words > LIMITS.generatedLineMaxWords) {
        const problem =
          `the line has ${words} words; it must have ${LIMITS.generatedLineMinWords} ` +
          `to ${LIMITS.generatedLineMaxWords}`;
        gate("script.schema", "fail", problem);
        feedback.splice(0, feedback.length, `In "line", ${problem}.`);
        lastGate = "script.schema";
        lastProblem = problem;
        continue;
      }
      gate("script.schema", "pass", "schema and shot rules hold");
      const findings = lintPronunciation(text);
      if (findings.length > 0) {
        const described = describeFindings(findings);
        gate("script.lint", "fail", `pronunciation lint findings: ${described}`);
        feedback.splice(
          0,
          feedback.length,
          `The line has words a speech model may pronounce wrongly: ${described}. ` +
            "Write a new line without them.",
        );
        lastGate = "script.lint";
        lastProblem = `the generated line failed the pronunciation lint: ${described}`;
        continue;
      }
      gate("script.lint", "pass", "no pronunciation lint findings");
      // The line is frozen from here on: it is written once and never rewritten.
      const line = makeLine(text, "generated");
      await ctx.writeJson("line.json", line);
      const script = toScript(parsed.data, line.id, voices);
      await ctx.writeJson("script.json", script);
      return { script, line };
    }

    const line = quotedLine;
    gate("script.schema", "pass", "schema and shot rules hold");
    const findings = lintPronunciation(line.text);
    gate(
      "script.lint",
      findings.length === 0 ? "pass" : "warn",
      findings.length === 0
        ? "no pronunciation lint findings"
        : `quoted line kept as written; findings for the pronunciation judge: ${describeFindings(findings)}`,
    );
    const script = toScript(parsed.data, line.id, voices);
    await ctx.writeJson("script.json", script);
    return { script, line };
  }

  throw new StageFailure({
    stage: "script",
    gate: lastGate,
    message: `No usable script after ${allowed} attempts: ${lastProblem}.`,
  });
}
