/**
 * AC-09. Assembly from clips shaped like the real models' (other sizes, 24
 * and 25 fps, a thumbnail stream, audio stream first, a talking clip a little
 * shorter than its take) yields an mp4 that passes every deterministic check
 * in SPEC.md, section 7.5, with the speech starting at the dialogue shot's
 * offset and the picture held only outside it. Every number here is measured
 * by the test itself.
 */
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  EXIT,
  LIMITS,
  QcReportSchema,
  type RunResult,
  ScriptSchema,
  TimelineSchema,
} from "../../src/contracts/index.js";
import { analyzeAudio } from "../fakes/audio.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { detectBlack, detectFreeze, FFMPEG, measureLoudness, probe } from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import { readRunFile, startTestRun, type TestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();
let test: TestRun;
let result: RunResult;
let finalPath: string;

beforeAll(async () => {
  test = await startTestRun(sandbox);
  result = await test.run({ idea: QUOTED_IDEA });
  finalPath = join(result.runDir, "final.mp4");
});

describe("AC-09 the assembled file", () => {
  it("is reported as the result of a passing run", () => {
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expect(result.manifest.status).toBe("passed");
    expect(result.manifest.final?.path).toBe("final.mp4");
    expect(result.message).toContain("final.mp4");
  });

  it("has the container, codecs, size and frame rate of the final format", async () => {
    const info = await probe(finalPath);
    expect(info.formatName).toContain("mp4");
    expect(info.videoStreams).toBe(1);
    expect(info.audioStreams).toBe(1);
    expect(info.video).toMatchObject({
      codec: "h264",
      pixelFormat: "yuv420p",
      width: LIMITS.finalWidth,
      height: LIMITS.finalHeight,
    });
    expect(info.video?.fps).toBeCloseTo(LIMITS.finalFps, 2);
    expect(info.audio?.codec).toBe("aac");
    expect(
      Math.abs((info.video?.durationSec ?? 0) - (info.audio?.durationSec ?? 0)),
    ).toBeLessThanOrEqual(LIMITS.maxAvDiffSec);
    expect(info.durationSec).toBeGreaterThanOrEqual(LIMITS.finalMinSec);
    expect(info.durationSec).toBeLessThanOrEqual(LIMITS.finalMaxSec);
    expect(Math.abs((result.manifest.final?.durationSec ?? 0) - info.durationSec)).toBeLessThan(
      0.1,
    );
  });

  it("is at the target loudness with headroom", async () => {
    const loudness = await measureLoudness(finalPath);
    expect(Math.abs(loudness.integratedLufs - LIMITS.targetLufs)).toBeLessThanOrEqual(
      LIMITS.lufsTolerance,
    );
    expect(loudness.truePeakDbtp).toBeLessThanOrEqual(LIMITS.maxTruePeakDbtp);
  });

  it("has no black or frozen stretch", async () => {
    expect(await detectBlack(finalPath, LIMITS.maxBlackSec)).toEqual([]);
    expect(await detectFreeze(finalPath, 1)).toEqual([]);
  });

  it("follows a timeline of the establishing shot and then the dialogue shot", async () => {
    const script = await readRunFile(result.runDir, "script.json", ScriptSchema);
    const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
    const info = await probe(finalPath);

    expect(timeline.clips.map((clip) => clip.shotId)).toEqual(script.shots.map((shot) => shot.id));
    const [establishing, dialogue] = timeline.clips;
    expect(establishing?.startSec).toBe(0);
    expect(establishing?.durationSec).toBeGreaterThanOrEqual(LIMITS.establishingMinSec);
    expect(establishing?.durationSec).toBeLessThanOrEqual(LIMITS.establishingMaxSec + 0.5);
    expect(dialogue?.startSec).toBeCloseTo(establishing?.durationSec ?? -1, 1);
    const end = (dialogue?.startSec ?? 0) + (dialogue?.durationSec ?? 0);
    expect(Math.abs(end - info.durationSec)).toBeLessThan(0.15);

    // The padded take where the dialogue shot starts, and the scene sound from the start.
    expect(timeline.audio).toHaveLength(2);
    const take = timeline.audio.find((entry) => entry.src.endsWith(".padded.wav"));
    expect(take?.startSec).toBeCloseTo(dialogue?.startSec ?? -1, 1);
    const bed = timeline.audio.find((entry) => entry.src === "sound/bed.wav");
    expect(bed?.startSec).toBe(0);
  });

  it("has the speech where the dialogue shot is, and no other voice anywhere", async () => {
    const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
    const dialogue = timeline.clips[1];
    const dialogueStart = dialogue?.startSec ?? 0;
    const dialogueEnd = dialogueStart + (dialogue?.durationSec ?? 0);

    const heard = await analyzeAudio(finalPath, FFMPEG);
    expect(heard.segments).toHaveLength(1);
    const speech = heard.segments[0];
    // The take is the first one made; nothing else is on the sound track.
    expect(speech?.take).toBe(1);
    // Lead-in of the padded take, then the short silence the fake voice starts with.
    const expectedStart = dialogueStart + LIMITS.leadInSec + 0.05;
    expect(Math.abs((speech?.startSec ?? 0) - expectedStart)).toBeLessThan(0.15);
    expect(speech?.endSec ?? 0).toBeLessThanOrEqual(
      dialogueEnd + LIMITS.speechIntervalToleranceSec,
    );
  });

  it("gives the dialogue shot the length of the padded take", async () => {
    const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
    const padded = result.manifest.artifacts.find((file) => file.path.endsWith(".padded.wav"));
    expect(padded, "the padded take is not among the artifacts").toBeDefined();
    const paddedSec = (await probe(join(result.runDir, padded?.path ?? ""))).durationSec;
    expect(Math.abs((timeline.clips[1]?.durationSec ?? 0) - paddedSec)).toBeLessThan(0.05);

    // The talking model was given the raw take, so its clip is shorter than
    // the shot by the lead-in and the tail, and a little more.
    const talking = result.manifest.artifacts.find(
      (file) => file.model === TEST_MODELS.dialogueClip.primary,
    );
    const clipSec = (await probe(join(result.runDir, talking?.path ?? ""))).durationSec;
    expect(paddedSec - clipSec).toBeGreaterThan(LIMITS.leadInSec + LIMITS.tailSec);
  });

  it("holds the picture for the lead-in and the tail, and lets it move under the speech", async () => {
    const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
    const dialogueStart = timeline.clips[1]?.startSec ?? 0;
    const speech = (await analyzeAudio(finalPath, FFMPEG)).segments[0];
    const speechStart = speech?.startSec ?? 0;
    const speechEnd = speech?.endSec ?? 0;

    const held = await detectFreeze(finalPath, 0.2);
    // The first frame of the talking clip stands for the lead-in...
    const lead = held.find((interval) => Math.abs(interval.startSec - dialogueStart) < 0.1);
    expect(
      lead,
      `no hold at the start of the dialogue shot: ${JSON.stringify(held)}`,
    ).toBeDefined();
    expect(Math.abs((lead?.endSec ?? 0) - (lead?.startSec ?? 0) - LIMITS.leadInSec)).toBeLessThan(
      0.1,
    );
    // ...its last frame for the tail...
    const tail = held.at(-1);
    expect(tail?.startSec ?? 0).toBeGreaterThan(speechEnd - 0.15);
    // ...and nothing stands still while the line is spoken: the lips are the
    // clip's, in step with the sound.
    for (const interval of held) {
      const overlap =
        Math.min(interval.endSec, speechEnd) - Math.max(interval.startSec, speechStart);
      expect(
        overlap,
        `the picture stands still under the speech: ${JSON.stringify(interval)}`,
      ).toBeLessThan(0.15);
    }
    expect(held.length).toBe(2);
  });

  it("comes with a QC report that passed", async () => {
    const report = await readRunFile(result.runDir, "qc.json", QcReportSchema);
    expect(report.passed).toBe(true);
    expect(report.gates.map((gate) => gate.gate).sort()).toEqual([
      "final.duration",
      "final.format",
      "final.loudness",
      "final.speech_interval",
      "final.verbatim",
    ]);
    expect(report.gates.every((gate) => gate.verdict === "pass" && gate.hard)).toBe(true);
  });
});
