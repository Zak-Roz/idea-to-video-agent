/**
 * Stage 5, shot clips (SPEC.md, sections 7.4 and 8). Each clip gets two
 * attempts on its primary model and one on the fallback. The dialogue clip is
 * made first: it is the one most likely to fail, and the run stops before
 * paying for the establishing clip if it does.
 */
import type {
  GateName,
  GateResult,
  Keyframe,
  LipJudge,
  MediaRef,
  Script,
  ShotClip,
  SpeechTake,
  VideoRequest,
} from "../contracts/index.js";
import { ATTEMPTS, LIMITS, LipJudgeSchema, ProviderError } from "../contracts/index.js";
import { StageFailure } from "../core/errors.js";
import { askJudge } from "../core/judge.js";
import {
  detectBlack,
  detectFreeze,
  isPortrait916,
  probe,
  sampleFrameSheets,
} from "../core/media.js";
import { linkUsable, type RunContext } from "../core/run-context.js";

/** The final file aims a little above the 8 s minimum so rounding cannot take it under. */
const TARGET_MIN_TOTAL_SEC = 9;
const LIP_FPS = 8;
const LIP_RECHECK_FPS = 16;

/**
 * Whole seconds for the establishing shot: long enough that the file reaches
 * its minimum length, short enough that it stays under 30 s.
 */
export function planEstablishingSec(paddedSec: number): number {
  const wanted = Math.ceil(TARGET_MIN_TOTAL_SEC - paddedSec);
  const upper = Math.min(
    LIMITS.establishingMaxSec,
    Math.floor(LIMITS.finalMaxSec - paddedSec - 0.5),
  );
  return Math.max(LIMITS.establishingMinSec, Math.min(wanted, upper));
}

export interface ShotsResult {
  clips: Record<string, ShotClip>;
  establishingSec: number;
  artifacts: MediaRef[];
}

interface ClipCheck {
  ok: boolean;
  failedGate: GateName | null;
  problem: string;
}

async function checkClip(
  ctx: RunContext,
  rel: string,
  kind: VideoRequest["kind"],
  expected: { durationSec: number; speech?: { startSec: number; endSec: number } },
  gate: (name: GateName, verdict: GateResult["verdict"], details: string) => void,
): Promise<ClipCheck & { durationSec: number }> {
  const path = ctx.abs(rel);
  const info = await probe(ctx.tools, path);
  const video = info.video;
  const durationSec = video?.durationSec ?? info.durationSec;
  const formatOk =
    video !== null && isPortrait916(video.width, video.height, LIMITS.aspectTolerance);
  gate(
    "clip.format",
    formatOk ? "pass" : "fail",
    video === null
      ? "the file has no video stream"
      : `video is ${video.width} x ${video.height}; 9:16 within ${LIMITS.aspectTolerance * 100}% is required`,
  );
  if (video === null) {
    return { ok: false, failedGate: "clip.format", problem: "no video stream", durationSec };
  }

  const motionProblems: string[] = [];
  const black = await detectBlack(ctx.tools, path, LIMITS.maxBlackSec);
  if (black.length > 0) {
    const first = black[0];
    motionProblems.push(
      `black from ${first?.startSec.toFixed(2)} s to ${first?.endSec.toFixed(2)} s`,
    );
  }
  const freezes = await detectFreeze(ctx.tools, path, LIMITS.maxFreezeInSpeechSec, durationSec);
  if (freezes.some((f) => f.startSec <= 0.2 && f.endSec >= durationSec - 0.2)) {
    motionProblems.push("the picture is frozen from start to end");
  } else if (expected.speech !== undefined) {
    const { startSec, endSec } = expected.speech;
    for (const freeze of freezes) {
      const overlap = Math.min(freeze.endSec, endSec) - Math.max(freeze.startSec, startSec);
      if (overlap > LIMITS.maxFreezeInSpeechSec) {
        motionProblems.push(`frozen for ${overlap.toFixed(2)} s while the line is spoken`);
      }
    }
  }
  gate(
    "clip.motion",
    motionProblems.length === 0 ? "pass" : "fail",
    motionProblems.length === 0 ? "no black or frozen stretch" : motionProblems.join("; "),
  );

  let durationOk: boolean;
  let durationDetails: string;
  if (kind === "image_to_video") {
    durationOk =
      Math.abs(durationSec - expected.durationSec) <= LIMITS.establishingDurationToleranceSec;
    durationDetails = `clip is ${durationSec.toFixed(2)} s; ${expected.durationSec} s ± ${LIMITS.establishingDurationToleranceSec} s was requested`;
  } else {
    const minSec = expected.durationSec - LIMITS.dialogueDurationSlackSec;
    durationOk = durationSec >= minSec;
    durationDetails = `clip is ${durationSec.toFixed(2)} s; at least ${minSec.toFixed(2)} s is required`;
  }
  gate("clip.duration", durationOk ? "pass" : "fail", durationDetails);

  if (!formatOk) return { ok: false, failedGate: "clip.format", problem: "not 9:16", durationSec };
  if (motionProblems.length > 0) {
    return {
      ok: false,
      failedGate: "clip.motion",
      problem: motionProblems.join("; "),
      durationSec,
    };
  }
  if (!durationOk) {
    return { ok: false, failedGate: "clip.duration", problem: durationDetails, durationSec };
  }
  return { ok: true, failedGate: null, problem: "", durationSec };
}

const LIP_PROMPT = [
  "These contact sheets show frames of one video in time order, left to right, top to bottom,",
  "sampled while the person is meant to be speaking.",
  "sameFaceThroughout: is the same person's face visible in every frame?",
  "mouthShapeChanges: does the shape of the mouth clearly change between frames?",
  "Answer each with yes, no or unsure, and use notes for anything that is wrong.",
].join("\n");

/** `none`: the judge gave no verdict, which says nothing about the clip (SPEC.md, 7.6). */
type LipVerdict = "pass" | "fail" | "none";

async function lipActivity(
  ctx: RunContext,
  rel: string,
  attempt: number,
  speech: { startSec: number; endSec: number },
  artifacts: MediaRef[],
): Promise<{ verdict: LipVerdict; details: string; evidence: string[] }> {
  const evidence: string[] = [];
  const notes: string[] = [];
  for (const [pass, fps] of [
    [1, LIP_FPS],
    [2, LIP_RECHECK_FPS],
  ] as const) {
    const prefix = rel.replace(/\.mp4$/, `-lip${pass}`);
    const sheets = (
      await sampleFrameSheets(ctx.tools, ctx.abs(rel), ctx.abs(prefix), { ...speech, fps })
    ).map((path) => path.slice(ctx.runDir.length + 1));
    for (const sheet of sheets) artifacts.push(await ctx.media(sheet, "ffmpeg"));
    evidence.push(...sheets);
    const judged = await askJudge(
      ctx,
      "shots",
      {
        task: "lip_judge",
        model: ctx.models.judge,
        prompt: `${LIP_PROMPT}\n(Check ${pass}.)`,
        media: sheets.map((path) => ({ kind: "image" as const, path: ctx.abs(path) })),
      },
      LipJudgeSchema,
      attempt,
    );
    if (!judged.verdict) {
      notes.push(`at ${fps} fps: ${judged.problem}`);
      return { verdict: "none", details: notes.join("; "), evidence };
    }
    const answer: LipJudge = judged.answer;
    const summary = `at ${fps} fps: same face ${answer.sameFaceThroughout}, mouth moves ${answer.mouthShapeChanges}${answer.notes ? ` (${answer.notes})` : ""}`;
    notes.push(summary);
    const answers = [answer.sameFaceThroughout, answer.mouthShapeChanges];
    if (answers.includes("no")) return { verdict: "fail", details: notes.join("; "), evidence };
    if (answers.every((value) => value === "yes")) {
      return { verdict: "pass", details: notes.join("; "), evidence };
    }
    // `unsure`: one denser re-check, then it fails.
  }
  return { verdict: "fail", details: `${notes.join("; ")}; still unsure`, evidence };
}

/**
 * The link the talking model fetches the take from. No clip is asked for with
 * a link that has run out or will within the safety margin: the request would
 * be refused, and no resume can bring the link back (SPEC.md, section 8).
 */
function usableTakeLink(ctx: RunContext, take: SpeechTake): string {
  const url = take.audio.remoteUrl;
  if (url !== undefined && linkUsable(take.audio.remoteUrlExpiresAt, ctx.now())) return url;
  const when =
    take.audio.remoteUrlExpiresAt === undefined
      ? "the take has no link"
      : `the link to take ${take.attempt} runs out at ${take.audio.remoteUrlExpiresAt}`;
  throw new StageFailure({
    stage: "shots",
    gate: null,
    message:
      `The talking model can no longer fetch the take: ${when}, and a link must work ` +
      `for at least ${LIMITS.linkSafetyMarginSec / 60} more minutes. A resume cannot ` +
      `make a new link; run the idea again to make a new take.`,
    resumable: false,
  });
}

async function makeClip(
  ctx: RunContext,
  args: {
    shotId: string;
    keyframe: Keyframe;
    kind: VideoRequest["kind"];
    models: { primary: string; fallback: string };
    prompt: string;
    durationSec: number;
    take: SpeechTake;
  },
  artifacts: MediaRef[],
): Promise<ShotClip> {
  // One set is two attempts on the primary and one on the fallback; a resume
  // after a failed gate adds another set (SPEC.md, section 8).
  const round = [
    ...Array<string>(ATTEMPTS.clipPrimary).fill(args.models.primary),
    ...Array<string>(ATTEMPTS.clipFallback).fill(args.models.fallback),
  ];
  const plan = Array.from({ length: ctx.options.rounds }, () => round).flat();
  // The talking model is driven by the raw take, so the line is spoken from
  // the start of its clip; the lead-in and the tail are made at assembly.
  const speech = { startSec: 0, endSec: args.take.speechSec };
  let lastGate: GateName | null = null;
  let lastProblem = "no clip was produced";

  for (let index = 0; index < plan.length; index += 1) {
    const attempt = index + 1;
    const model = plan[index] ?? args.models.primary;
    ctx.attempt("shots", attempt, args.shotId);
    const gate = (
      name: GateName,
      verdict: GateResult["verdict"],
      details: string,
      evidence: string[],
    ): void => {
      ctx.gate({
        gate: name,
        stage: "shots",
        attempt,
        hard: true,
        verdict,
        details: `${model}: ${details}`,
        evidence,
        shotId: args.shotId,
      });
    };

    const base = {
      model,
      imagePath: ctx.abs(args.keyframe.image.path),
      aspectRatio: "9:16" as const,
      quality: ctx.options.quality,
      attempt,
    };
    let request: VideoRequest;
    if (args.kind === "audio_driven") {
      const audioUrl = usableTakeLink(ctx, args.take);
      request = {
        ...base,
        kind: "audio_driven",
        audioPath: ctx.abs(args.take.audio.path),
        audioUrl,
        durationSec: args.durationSec,
        prompt: args.prompt,
      };
    } else {
      request = {
        ...base,
        kind: "image_to_video",
        prompt: args.prompt,
        durationSec: args.durationSec,
        sound: ctx.options.sceneSound,
      };
    }

    let response: Awaited<ReturnType<typeof ctx.services.video>>;
    try {
      response = await ctx.services.video("shots", request);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      lastGate = null;
      lastProblem = `${model} failed (${error.kind})`;
      continue;
    }

    const rel = `clips/${args.shotId}-${attempt}.mp4`;
    const video: MediaRef = {
      ...(await ctx.media(rel, model, response.video)),
      ...(response.remoteUrl === undefined ? {} : { remoteUrl: response.remoteUrl }),
      ...(response.remoteUrlExpiresAt === undefined
        ? {}
        : { remoteUrlExpiresAt: response.remoteUrlExpiresAt }),
    };
    artifacts.push(video);

    const check = await checkClip(
      ctx,
      rel,
      args.kind,
      args.kind === "audio_driven"
        ? { durationSec: args.durationSec, speech }
        : { durationSec: args.durationSec },
      (name, verdict, details) => gate(name, verdict, details, [rel]),
    );
    if (!check.ok) {
      lastGate = check.failedGate;
      lastProblem = `${model}: ${check.problem}`;
      continue;
    }

    if (args.kind === "audio_driven") {
      const lip = await lipActivity(ctx, rel, attempt, speech, artifacts);
      const evidence = [rel, ...lip.evidence];
      if (lip.verdict === "none") {
        // The clip was never judged, so it is not replaced: the gate fails as it stands.
        // The clip is in the cache, so a resume or a rerun pays only for the judge.
        gate("clip.lip_activity", "fail", lip.details, evidence);
        throw new StageFailure({
          stage: "shots",
          gate: "clip.lip_activity",
          message: `The lip-activity judge gave no verdict on ${rel}: ${lip.details}.`,
        });
      }
      gate("clip.lip_activity", lip.verdict, lip.details, evidence);
      if (lip.verdict === "fail") {
        lastGate = "clip.lip_activity";
        lastProblem = `${model}: no clear lip movement (${lip.details})`;
        continue;
      }
    }
    return { shotId: args.shotId, attempt, video, durationSec: check.durationSec };
  }

  throw new StageFailure({
    stage: "shots",
    gate: lastGate,
    message: `No usable ${args.shotId} clip after ${plan.length} attempts: ${lastProblem}.`,
  });
}

export async function shotsStage(
  ctx: RunContext,
  script: Script,
  take: SpeechTake,
  keyframes: Record<string, Keyframe>,
): Promise<ShotsResult> {
  const [establishingShot, dialogueShot] = script.shots;
  const artifacts: MediaRef[] = [];
  const keyframe = (shotId: string): Keyframe => {
    const found = keyframes[shotId];
    if (found === undefined) throw new Error(`No keyframe for shot ${shotId}`);
    return found;
  };

  const dialogue = await makeClip(
    ctx,
    {
      shotId: dialogueShot.id,
      keyframe: keyframe(dialogueShot.id),
      kind: "audio_driven",
      models: ctx.models.dialogueClip,
      prompt: `${dialogueShot.action}. Emotion: ${dialogueShot.emotion}. Camera: ${dialogueShot.camera}.`,
      // The clip is as long as the raw take, minus the quiet end the model leaves out.
      durationSec: take.speechSec,
      take,
    },
    artifacts,
  );

  const establishingSec = planEstablishingSec(take.paddedSec);
  const establishing = await makeClip(
    ctx,
    {
      shotId: establishingShot.id,
      keyframe: keyframe(establishingShot.id),
      kind: "image_to_video",
      models: ctx.models.establishingClip,
      prompt:
        `${establishingShot.action}. Camera: ${establishingShot.camera}. ${script.style}. ` +
        (ctx.options.sceneSound
          ? "Only the natural sound of the place, with no single voice standing out, no speech and no music. "
          : "") +
        "No speech, no text on screen.",
      durationSec: establishingSec,
      take,
    },
    artifacts,
  );

  return {
    clips: { [establishing.shotId]: establishing, [dialogue.shotId]: dialogue },
    establishingSec,
    artifacts,
  };
}
