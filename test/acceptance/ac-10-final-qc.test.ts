/**
 * AC-10. Final QC fails on each of: wrong duration, missing audio, wrong
 * aspect ratio, transcript mismatch. The files are built by the test, each
 * wrong in exactly one way, and handed to the final-file gate directly.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type FinalQcInput,
  type GateName,
  type Line,
  type QcReport,
  QcReportSchema,
} from "../../src/contracts/index.js";
import { createFakeWorld, type TakePlan } from "../fakes/world.js";
import { buildFinalLike, type FinalLikeOptions } from "../support/final-like.js";
import { loadImplementation } from "../support/implementation.js";
import { FFMPEG, FFPROBE } from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import { sha256, useSandbox } from "../support/run.js";

const sandbox = useSandbox();
const TEXT = "Meet me at the old lighthouse before midnight";
const LINE: Line = { id: "line-1", text: TEXT, sha256: sha256(TEXT), source: "quoted" };

interface Case {
  name: string;
  /** What the voice in the file says. Default: the line. */
  spoken?: string;
  take?: TakePlan;
  file?: Partial<FinalLikeOptions>;
  /** Tell the gate the dialogue shot is somewhere else. */
  dialogue?: { startSec: number; endSec: number };
}

async function check(testCase: Case): Promise<QcReport> {
  const { runFinalQc } = await loadImplementation();
  const dir = join(sandbox.root, testCase.name);
  await mkdir(dir, { recursive: true });

  const world = createFakeWorld({ models: TEST_MODELS });
  const built = await buildFinalLike({
    dir,
    name: testCase.name,
    take: world.speak(testCase.spoken ?? TEXT, testCase.take),
    establishingSec: 5,
    ...testCase.file,
  });
  const input: FinalQcInput = {
    videoPath: built.path,
    line: LINE,
    dialogue: testCase.dialogue ?? built.dialogue,
    gateway: world.gateway,
    models: TEST_MODELS,
    workDir: dir,
    ffmpegPath: FFMPEG,
    ffprobePath: FFPROBE,
  };
  return QcReportSchema.parse(await runFinalQc(input));
}

function verdictOf(report: QcReport, gate: GateName): string | undefined {
  return report.gates.find((result) => result.gate === gate)?.verdict;
}

describe("AC-10 final-file gate", () => {
  it("passes a correct file and reports what it measured", async () => {
    const report = await check({ name: "good" });
    expect(report.gates.filter((gate) => gate.verdict !== "pass")).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.measurements).toMatchObject({
      width: 720,
      height: 1280,
      videoCodec: "h264",
      pixelFormat: "yuv420p",
      audioCodec: "aac",
    });
    expect(report.measurements.durationSec).toBeCloseTo(8.71, 0);
    expect(report.measurements.integratedLufs).toBeCloseTo(-14, 0);
    expect(report.measurements.speechStartSec).toBeCloseTo(5.35, 0);
  });

  it.each<[string, Case, GateName]>([
    [
      "a file shorter than 8 seconds",
      { name: "short", file: { establishingSec: 2 } },
      "final.duration",
    ],
    [
      "a file longer than 30 seconds",
      { name: "long", file: { establishingSec: 28 } },
      "final.duration",
    ],
    ["a file with no audio stream", { name: "silent", file: { noAudio: true } }, "final.format"],
    ["a file that is not 9:16", { name: "wide", file: { landscape: true } }, "final.format"],
    ["a file that is too quiet", { name: "quiet", file: { targetLufs: -24 } }, "final.loudness"],
    [
      "a voice that says something else",
      { name: "other-words", spoken: "Meet me at the cold lighthouse before midnight" },
      "final.verbatim",
    ],
    [
      "a voice that says more than the line",
      { name: "extra-words", spoken: `${TEXT} and bring the lantern` },
      "final.verbatim",
    ],
    [
      "speech outside the dialogue shot",
      { name: "misplaced", dialogue: { startSec: 0, endSec: 3 } },
      "final.speech_interval",
    ],
  ])("fails %s", async (_description, testCase, gate) => {
    const report = await check(testCase);
    expect(verdictOf(report, gate), JSON.stringify(report.gates, null, 2)).toBe("fail");
    expect(report.passed).toBe(false);
  });

  it("passes a film with scene sound under it: what a recognizer notes about sound is not a word", async () => {
    const { runFinalQc } = await loadImplementation();
    const dir = join(sandbox.root, "with-bed");
    await mkdir(dir, { recursive: true });
    const world = createFakeWorld({ models: TEST_MODELS });
    // Scene sound from the fake video model, long enough for the whole film.
    const keyframe = join(dir, "keyframe.png");
    const image = await world.gateway.image.generate({
      model: TEST_MODELS.keyframes,
      prompt: "a harbour",
      aspectRatio: "9:16",
      attempt: 1,
    });
    await writeFile(keyframe, image.image);
    const clip = await world.gateway.video.generate({
      kind: "image_to_video",
      model: TEST_MODELS.establishingClip.primary,
      imagePath: keyframe,
      aspectRatio: "9:16",
      quality: "draft",
      attempt: 1,
      prompt: "rain on the harbour",
      durationSec: 12,
      sound: true,
    });
    const bedPath = join(dir, "bed-source.mp4");
    await writeFile(bedPath, clip.video);
    const built = await buildFinalLike({
      dir,
      name: "with-bed",
      take: world.speak(TEXT),
      establishingSec: 5,
      bedPath,
    });
    const report = QcReportSchema.parse(
      await runFinalQc({
        videoPath: built.path,
        line: LINE,
        dialogue: built.dialogue,
        gateway: world.gateway,
        models: TEST_MODELS,
        workDir: dir,
        ffmpegPath: FFMPEG,
        ffprobePath: FFPROBE,
      }),
    );
    // Both recognizers wrote a note at the very start of the film, where the
    // bed begins. It is neither an extra word nor where the speech starts.
    expect(report.gates.filter((gate) => gate.verdict !== "pass")).toEqual([]);
    expect(report.passed).toBe(true);
    expect(report.measurements.speechStartSec).toBeCloseTo(5.35, 0);
    expect(world.count({ capability: "stt", model: TEST_MODELS.recognizerTieBreak })).toBe(0);
  });

  it("applies the two-of-three rule to the final sound track", async () => {
    const { runFinalQc } = await loadImplementation();
    const dir = join(sandbox.root, "two-of-three");
    await mkdir(dir, { recursive: true });
    // One recognizer always mishears this take; the tie-break settles it.
    const world = createFakeWorld({
      models: TEST_MODELS,
      scenario: {
        mishear: [
          {
            model: TEST_MODELS.recognizers[0],
            take: 1,
            text: "Meet me at the cold lighthouse before midnight",
          },
        ],
      },
    });
    const built = await buildFinalLike({
      dir,
      name: "two-of-three",
      take: world.speak(TEXT),
      establishingSec: 5,
    });
    const report = await runFinalQc({
      videoPath: built.path,
      line: LINE,
      dialogue: built.dialogue,
      gateway: world.gateway,
      models: TEST_MODELS,
      workDir: dir,
      ffmpegPath: FFMPEG,
      ffprobePath: FFPROBE,
    });
    expect(verdictOf(report, "final.verbatim")).toBe("pass");
    expect(world.count({ capability: "stt", model: TEST_MODELS.recognizerTieBreak })).toBe(1);
  });
});
