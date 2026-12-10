/**
 * Stage 4, keyframes (SPEC.md, section 7.3). The dialogue keyframe is made
 * first so the establishing keyframe can use it as a reference for the
 * character. Size is checked before any judge is paid for.
 */
import type { z } from "zod";
import type {
  Answer,
  GateName,
  GateResult,
  Keyframe,
  LlmTask,
  MediaRef,
  Script,
} from "../contracts/index.js";
import {
  ATTEMPTS,
  DialogueKeyframeJudgeSchema,
  EstablishingKeyframeJudgeSchema,
  LIMITS,
  ProviderError,
} from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import { askJudge } from "../core/judge.js";
import { isPortrait916, probe } from "../core/media.js";
import type { RunContext } from "../core/run-context.js";

type ShotKind = "establishing" | "dialogue";

const QUESTIONS: Record<string, string> = {
  onePersonIsSubject: "Exactly one person is the clear subject of the image.",
  noRenderedText: "There is no rendered text, caption, watermark, logo or interface element.",
  matchesCharacterAndSetting: "The person and the place match the description.",
  noAnatomicalDefects: "There are no obvious anatomical defects (hands, eyes, teeth, limbs).",
  faceFullyVisible: "The person's face is fully visible, not cropped or covered.",
  faceRoughlyFrontal: "The face is turned roughly toward the camera.",
  mouthClosed: "The mouth is closed.",
};
/** Questions asked about the dialogue keyframe only. */
const FACE_QUESTIONS = new Set(["faceFullyVisible", "faceRoughlyFrontal", "mouthClosed"]);
/** `unsure` on these fails; on the other questions it only warns. */
const STRICT_FACE_QUESTIONS = new Set(["faceFullyVisible", "faceRoughlyFrontal"]);
/** Any answer here only warns (SPEC.md, section 7.3, v0.7). */
const WARN_ONLY_QUESTIONS = new Set(["mouthClosed"]);

function imagePrompt(script: Script, kind: ShotKind, feedback: string[]): string {
  const shot = kind === "dialogue" ? script.shots[1] : script.shots[0];
  const parts = [
    `Vertical 9:16 photograph, ${script.style}.`,
    `Setting: ${script.setting}.`,
    `Character: ${script.character.description}.`,
    `Shot: ${shot.action}. Camera: ${shot.camera}.`,
  ];
  if (kind === "dialogue") {
    parts.push(
      "Medium close-up of this one person facing the camera, whole face visible and in focus,",
      "mouth closed, neutral starting expression, nobody else in frame.",
    );
  } else {
    parts.push("The same character is in the scene, the clear subject; nobody else in frame.");
  }
  parts.push("No text, captions, letters, logos, watermarks or interface elements anywhere.");
  if (feedback.length > 0)
    parts.push(`Avoid the problems of the last attempt: ${feedback.join(" ")}`);
  return parts.join(" ");
}

function judgePrompt(script: Script, kind: ShotKind): string {
  const keys = Object.keys(QUESTIONS).filter(
    (key) => kind === "dialogue" || !FACE_QUESTIONS.has(key),
  );
  return [
    "Look at the image and answer each question with yes, no or unsure.",
    `Character description: ${script.character.description}`,
    `Setting description: ${script.setting}`,
    "",
    ...keys.map((key) => `${key}: ${QUESTIONS[key]}`),
    "",
    "Use notes to say briefly what is wrong, if anything.",
  ].join("\n");
}

function verdictOf(answers: Record<string, unknown>): {
  verdict: GateResult["verdict"];
  problems: string[];
} {
  const problems: string[] = [];
  let verdict: GateResult["verdict"] = "pass";
  for (const [key, value] of Object.entries(answers)) {
    if (key === "notes") continue;
    const answer = value as Answer;
    if (WARN_ONLY_QUESTIONS.has(key)) {
      if (answer !== "yes") {
        if (verdict === "pass") verdict = "warn";
        problems.push(`${key}: ${answer}`);
      }
    } else if (answer === "no" || (answer === "unsure" && STRICT_FACE_QUESTIONS.has(key))) {
      verdict = "fail";
      problems.push(`${key}: ${answer}`);
    } else if (answer === "unsure") {
      if (verdict === "pass") verdict = "warn";
      problems.push(`${key}: unsure`);
    }
  }
  return { verdict, problems };
}

export interface KeyframesResult {
  keyframes: Record<string, Keyframe>;
  artifacts: MediaRef[];
}

async function makeKeyframe(
  ctx: RunContext,
  script: Script,
  kind: ShotKind,
  references: string[],
  artifacts: MediaRef[],
): Promise<Keyframe> {
  const shotId = kind === "dialogue" ? script.shots[1].id : script.shots[0].id;
  const feedback: string[] = [];
  let lastGate: GateName | null = null;
  let lastProblem = "no image was produced";

  const allowed = ctx.allowed(ATTEMPTS.keyframesPerShot);
  for (let attempt = 1; attempt <= allowed; attempt += 1) {
    ctx.attempt("keyframes", attempt, shotId);
    const gate = (name: GateName, verdict: GateResult["verdict"], details: string, rel: string) =>
      ctx.gate({
        gate: name,
        stage: "keyframes",
        attempt,
        hard: true,
        verdict,
        details,
        evidence: [rel],
        shotId,
      });

    const prompt = imagePrompt(script, kind, feedback);
    let response: Awaited<ReturnType<typeof ctx.services.image>>;
    try {
      response = await ctx.services.image("keyframes", {
        model: ctx.models.keyframes,
        prompt,
        aspectRatio: "9:16",
        attempt,
        ...(references.length > 0 ? { referenceImagePaths: references } : {}),
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      lastProblem = `the image model failed: ${error.message}`;
      continue;
    }

    // Named by what the file holds: the real model answers JPEG even when asked for PNG.
    const rel = `keyframes/${shotId}-${attempt}.${response.format}`;
    const image = await ctx.media(rel, ctx.models.keyframes, response.image);
    artifacts.push(image);

    const info = await probe(ctx.tools, ctx.abs(rel));
    const width = info.video?.width ?? 0;
    const height = info.video?.height ?? 0;
    const sizeOk =
      isPortrait916(width, height, LIMITS.aspectTolerance) &&
      width >= LIMITS.finalWidth &&
      height >= LIMITS.finalHeight;
    gate(
      "keyframe.format",
      sizeOk ? "pass" : "fail",
      `image is ${width} x ${height}; 9:16 within ${LIMITS.aspectTolerance * 100}% and at least ` +
        `${LIMITS.finalWidth} x ${LIMITS.finalHeight} is required`,
      rel,
    );
    if (!sizeOk) {
      feedback.splice(0, feedback.length, `The image must be portrait 9:16, at least 720 x 1280.`);
      lastGate = "keyframe.format";
      lastProblem = `the image is ${width} x ${height}`;
      continue;
    }

    const task: LlmTask =
      kind === "dialogue" ? "dialogue_keyframe_judge" : "establishing_keyframe_judge";
    const schema: z.ZodType<Record<string, unknown>> =
      kind === "dialogue" ? DialogueKeyframeJudgeSchema : EstablishingKeyframeJudgeSchema;
    const judged = await askJudge<Record<string, unknown>>(
      ctx,
      "keyframes",
      {
        task,
        model: ctx.models.judge,
        prompt: judgePrompt(script, kind),
        media: [{ kind: "image", path: ctx.abs(rel) }],
      },
      schema,
      attempt,
    );
    if (!judged.verdict) {
      // No verdict says nothing about the image, so it is not replaced (SPEC.md, 7.6).
      gate("keyframe.judge", "fail", judged.problem, rel);
      throw new StageFailure({
        stage: "keyframes",
        gate: "keyframe.judge",
        message: `The keyframe judge gave no verdict on ${rel}: ${judged.problem}.`,
      });
    }
    const answers = judged.answer;

    const { verdict, problems } = verdictOf(answers);
    const notes = typeof answers.notes === "string" && answers.notes !== "" ? answers.notes : "";
    gate(
      "keyframe.judge",
      verdict,
      problems.length === 0
        ? "every question answered yes"
        : `${problems.join(", ")}${notes ? `. Notes: ${notes}` : ""}`,
      rel,
    );
    if (verdict === "fail") {
      feedback.splice(0, feedback.length, `${problems.join(", ")}.${notes ? ` ${notes}` : ""}`);
      lastGate = "keyframe.judge";
      lastProblem = `the judge rejected the image (${problems.join(", ")})`;
      continue;
    }
    return { shotId, attempt, image, prompt };
  }

  throw new StageFailure({
    stage: "keyframes",
    gate: lastGate,
    message: `No usable ${kind} keyframe after ${allowed} attempts: ${lastProblem}.`,
  });
}

export async function keyframesStage(ctx: RunContext, script: Script): Promise<KeyframesResult> {
  const artifacts: MediaRef[] = [];
  const dialogue = await makeKeyframe(ctx, script, "dialogue", [], artifacts);
  const establishing = await makeKeyframe(
    ctx,
    script,
    "establishing",
    [ctx.abs(dialogue.image.path)],
    artifacts,
  );
  return {
    keyframes: { [establishing.shotId]: establishing, [dialogue.shotId]: dialogue },
    artifacts,
  };
}
