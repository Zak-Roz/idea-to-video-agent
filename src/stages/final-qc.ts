/**
 * Stage 7, the final-file gate (SPEC.md, section 7.5). Works on any file, so
 * it is also exported on its own as `runFinalQc`.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  GateName,
  GateResult,
  Line,
  ModelConfig,
  QcReport,
  StageName,
} from "../contracts/index.js";
import { LIMITS, ProviderError } from "../contracts/index.js";
import { errorMessage } from "../core/errors.js";
import { extractAudio, isPortrait916, measureLoudness, probe, type Tools } from "../core/media.js";
import type { Services } from "../core/services.js";
import { checkVerbatim, speechSpan } from "../core/verbatim.js";

export interface FinalQcArgs {
  videoPath: string;
  line: Line;
  dialogue: { startSec: number; endSec: number };
  services: Services;
  models: ModelConfig;
  tools: Tools;
  /** Absolute directory for the extracted sound track. */
  workDir: string;
  attempt: number;
  /** Evidence paths to record with each gate. */
  evidence: string[];
}

const STAGE: StageName = "final-qc";

export async function finalQc(args: FinalQcArgs): Promise<QcReport> {
  const gates: GateResult[] = [];
  const gate = (name: GateName, passed: boolean, details: string): void => {
    gates.push({
      gate: name,
      stage: STAGE,
      attempt: args.attempt,
      hard: true,
      verdict: passed ? "pass" : "fail",
      details,
      evidence: args.evidence,
    });
  };
  const measurements: QcReport["measurements"] = {
    durationSec: null,
    width: null,
    height: null,
    fps: null,
    videoCodec: null,
    pixelFormat: null,
    audioCodec: null,
    avDiffSec: null,
    integratedLufs: null,
    truePeakDbtp: null,
    speechStartSec: null,
    speechEndSec: null,
  };

  let info: Awaited<ReturnType<typeof probe>> | null = null;
  try {
    info = await probe(args.tools, args.videoPath);
  } catch (error) {
    gate("final.format", false, `the file could not be read: ${errorMessage(error)}`);
  }

  if (info !== null) {
    const { video, audio } = info;
    measurements.durationSec = info.durationSec;
    measurements.width = video?.width ?? null;
    measurements.height = video?.height ?? null;
    measurements.fps = video?.fps ?? null;
    measurements.videoCodec = video?.codec ?? null;
    measurements.pixelFormat = video?.pixelFormat ?? null;
    measurements.audioCodec = audio?.codec ?? null;
    measurements.avDiffSec =
      video !== null && audio !== null ? Math.abs(video.durationSec - audio.durationSec) : null;

    const problems: string[] = [];
    if (!info.formatName.split(",").includes("mp4"))
      problems.push(`container is ${info.formatName}`);
    if (info.videoStreams !== 1) problems.push(`${info.videoStreams} video streams`);
    if (info.audioStreams !== 1) problems.push(`${info.audioStreams} audio streams`);
    if (video !== null) {
      if (video.codec !== "h264") problems.push(`video codec ${video.codec}`);
      if (video.pixelFormat !== "yuv420p") problems.push(`pixel format ${video.pixelFormat}`);
      if (video.width !== LIMITS.finalWidth || video.height !== LIMITS.finalHeight) {
        problems.push(`size ${video.width} x ${video.height}`);
      }
      if (!isPortrait916(video.width, video.height, LIMITS.aspectTolerance)) {
        problems.push("not 9:16");
      }
      if (Math.abs(video.fps - LIMITS.finalFps) > 0.01) problems.push(`${video.fps} fps`);
    }
    if (audio !== null && audio.codec !== "aac") problems.push(`audio codec ${audio.codec}`);
    if (measurements.avDiffSec !== null && measurements.avDiffSec > LIMITS.maxAvDiffSec) {
      problems.push(`audio and video lengths differ by ${measurements.avDiffSec.toFixed(3)} s`);
    }
    gate(
      "final.format",
      problems.length === 0,
      problems.length === 0
        ? "mp4, one H.264 yuv420p 720 x 1280 30 fps stream, one AAC stream"
        : problems.join("; "),
    );

    const durationOk =
      info.durationSec >= LIMITS.finalMinSec && info.durationSec <= LIMITS.finalMaxSec;
    gate(
      "final.duration",
      durationOk,
      `${info.durationSec.toFixed(2)} s; ${LIMITS.finalMinSec} to ${LIMITS.finalMaxSec} s is required`,
    );
  }

  const hasAudio = info !== null && info.audio !== null;
  if (hasAudio) {
    try {
      const loudness = await measureLoudness(args.tools, args.videoPath);
      measurements.integratedLufs = Number.isFinite(loudness.integratedLufs)
        ? loudness.integratedLufs
        : null;
      measurements.truePeakDbtp = Number.isFinite(loudness.truePeakDbtp)
        ? loudness.truePeakDbtp
        : null;
      const lufsOk =
        measurements.integratedLufs !== null &&
        Math.abs(measurements.integratedLufs - LIMITS.targetLufs) <= LIMITS.lufsTolerance;
      const peakOk = loudness.truePeakDbtp <= LIMITS.maxTruePeakDbtp;
      gate(
        "final.loudness",
        lufsOk && peakOk,
        `integrated ${loudness.integratedLufs.toFixed(1)} LUFS (target ${LIMITS.targetLufs} ± ` +
          `${LIMITS.lufsTolerance}), true peak ${loudness.truePeakDbtp.toFixed(1)} dBTP ` +
          `(at most ${LIMITS.maxTruePeakDbtp})`,
      );
    } catch (error) {
      gate("final.loudness", false, `loudness could not be measured: ${errorMessage(error)}`);
    }
  } else {
    gate("final.loudness", false, "the file has no audio stream");
  }

  let transcripts: QcReport["transcripts"] = [];
  if (hasAudio) {
    await mkdir(args.workDir, { recursive: true });
    const trackPath = join(args.workDir, `final-audio-${args.attempt}.wav`);
    await extractAudio(args.tools, args.videoPath, trackPath);
    try {
      const verdict = await checkVerbatim(
        args.services,
        STAGE,
        args.models,
        trackPath,
        args.line.text,
      );
      transcripts = verdict.transcripts;
      gate("final.verbatim", verdict.passed, verdict.details);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      gate("final.verbatim", false, `a recognizer failed: ${error.message}`);
    }

    const span = speechSpan(transcripts);
    measurements.speechStartSec = span?.startSec ?? null;
    measurements.speechEndSec = span?.endSec ?? null;
    const tolerance = LIMITS.speechIntervalToleranceSec;
    const inside =
      span !== null &&
      span.startSec >= args.dialogue.startSec - tolerance &&
      span.endSec <= args.dialogue.endSec + tolerance;
    gate(
      "final.speech_interval",
      inside,
      span === null
        ? "no speech was recognized"
        : `speech from ${span.startSec.toFixed(2)} s to ${span.endSec.toFixed(2)} s; the dialogue ` +
            `shot is ${args.dialogue.startSec.toFixed(2)} s to ${args.dialogue.endSec.toFixed(2)} s`,
    );
  } else {
    gate("final.verbatim", false, "the file has no audio stream");
    gate("final.speech_interval", false, "the file has no audio stream");
  }

  return {
    passed: gates.every((result) => result.verdict === "pass"),
    gates,
    measurements,
    transcripts,
  };
}
