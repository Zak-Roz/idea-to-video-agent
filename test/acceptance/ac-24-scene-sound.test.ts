/**
 * AC-24. Scene sound: the establishing clip is asked for with the sound of its
 * scene, and that sound is carried under the whole film as a quiet bed: the
 * clip's own sound under the first shot, its steadiest stretch repeated under
 * the second. It is decoration: sound with words in it, a clip with no sound,
 * a failed final check and `--no-sound` each give a film without a bed, never
 * a failed run. SPEC.md, section 4.
 *
 * The fake clip's sound is an even bed with one louder event at 60% of the
 * clip, which is what makes "the steadiest stretch" something a test can see.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXIT,
  LIMITS,
  QcReportSchema,
  type RunResult,
  TimelineSchema,
} from "../../src/contracts/index.js";
import { analyzeAudio } from "../fakes/audio.js";
import { SCENE_EVENT_AT, SCENE_EVENT_SEC, type Scenario } from "../fakes/world.js";
import { MISHEARD, QUOTED_IDEA } from "../support/ideas.js";
import { FFMPEG, levelsDb, measureLoudness, probe } from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import {
  fileExists,
  readRunFile,
  startTestRun,
  type TestRun,
  useSandbox,
  verdicts,
} from "../support/run.js";

const sandbox = useSandbox();
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;
const TIE_BREAK = TEST_MODELS.recognizerTieBreak;
const SILENT_PRIMARY = TEST_MODELS.establishingClip.primary;
const BED = "sound/bed.wav";
/** Digital silence, with room for what an encoder leaves behind. */
const SILENCE_DB = -60;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

/** Levels of the windows that lie wholly inside `[fromSec, toSec]`. */
function inside(levels: number[], windowSec: number, fromSec: number, toSec: number): number[] {
  return levels.filter((_level, index) => {
    const start = index * windowSec;
    return start >= fromSec - 1e-9 && start + windowSec <= toSec + 1e-9;
  });
}

async function shots(result: RunResult) {
  const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
  const establishingSec = timeline.clips[0]?.durationSec ?? 0;
  const finalPath = join(result.runDir, "final.mp4");
  return { timeline, establishingSec, finalPath, totalSec: (await probe(finalPath)).durationSec };
}

/** A film made without a bed: its first shot is silent and the timeline has no bed. */
async function expectNoBed(test: TestRun, result: RunResult): Promise<void> {
  expect(result.exitCode, result.message).toBe(EXIT.ok);
  const { timeline, establishingSec, finalPath } = await shots(result);
  expect(timeline.audio.map((entry) => entry.src)).not.toContain(BED);
  const first = inside(await levelsDb(finalPath, 0.1), 0.1, 0.2, establishingSec - 0.2);
  expect(first.length).toBeGreaterThan(10);
  expect(Math.max(...first)).toBeLessThan(SILENCE_DB);
  // The line is still there and still right.
  const qc = await readRunFile(result.runDir, "qc.json", QcReportSchema);
  expect(qc.passed).toBe(true);
  expect(test.world.count({ capability: "tts" })).toBe(1);
}

describe("AC-24 a film with scene sound", () => {
  it("asks the establishing model for sound, and uses it when no recognizer hears words in it", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const silent = test.world.select({ capability: "video", videoKind: "image_to_video" });
    expect(silent.map((call) => call.video?.sound)).toEqual([true]);
    expect(verdicts(result.manifest, "sound.no_speech")).toEqual(["pass"]);
    expect(result.manifest.artifacts.map((file) => file.path)).toContain(BED);
    // Two recognizers were enough to know there are no words in it.
    expect(test.world.count({ capability: "stt", model: TIE_BREAK })).toBe(0);
  });

  it("carries the sound under the whole film: no silent stretch, and well below the voice", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    const { establishingSec, finalPath, totalSec } = await shots(result);

    const levels = await levelsDb(finalPath, 0.1);
    const audible = inside(
      levels,
      0.1,
      LIMITS.sceneSoundFadeInSec,
      totalSec - LIMITS.sceneSoundFadeOutSec,
    );
    expect(Math.min(...audible), "there is a silent stretch in the film").toBeGreaterThan(
      SILENCE_DB,
    );

    // One voice, where the dialogue shot is; the bed does not count as one.
    const heard = await analyzeAudio(finalPath, FFMPEG);
    expect(heard.segments).toHaveLength(1);
    const speech = heard.segments[0];
    expect(speech?.take).toBe(1);
    const voice = Math.max(...inside(levels, 0.1, speech?.startSec ?? 0, speech?.endSec ?? 0));
    const first = median(inside(levels, 0.1, LIMITS.sceneSoundFadeInSec, establishingSec - 0.1));
    expect(voice - first).toBeGreaterThan(12);

    // The loudness of the film is set with the bed in it.
    const loudness = await measureLoudness(finalPath);
    expect(Math.abs(loudness.integratedLufs - LIMITS.targetLufs)).toBeLessThanOrEqual(
      LIMITS.lufsTolerance,
    );
    const qc = await readRunFile(result.runDir, "qc.json", QcReportSchema);
    expect(qc.passed).toBe(true);
  });

  it("builds the bed from the clip's sound and, after the cut, from its steadiest stretch", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    const { establishingSec, totalSec } = await shots(result);
    const bedPath = join(result.runDir, BED);
    expect(Math.abs((await probe(bedPath)).durationSec - totalSec)).toBeLessThan(0.1);

    const window = 0.25;
    const levels = await levelsDb(bedPath, window);
    const eventFrom = SCENE_EVENT_AT * establishingSec;
    const eventTo = eventFrom + SCENE_EVENT_SEC;

    // Under the first shot: the clip's sound, at the level the bed is given,
    // with its event where the model put it.
    const steady = median([
      ...inside(levels, window, 0.75, eventFrom - window),
      ...inside(levels, window, eventTo + window, establishingSec - window),
    ]);
    expect(steady).toBeGreaterThan(LIMITS.sceneSoundLufs - 3.5);
    expect(steady).toBeLessThan(LIMITS.sceneSoundLufs + 2.5);
    const event = Math.max(
      ...levels.filter(
        (_level, index) => index * window < eventTo && (index + 1) * window > eventFrom,
      ),
    );
    expect(event - steady, "the event of the clip's sound is not in the bed").toBeGreaterThan(8);

    // Under the second shot: the steady stretch again and again, a little
    // lower, and the event never comes back.
    const after = inside(levels, window, establishingSec + 0.5, totalSec - 1);
    expect(after.length).toBeGreaterThan(4);
    expect(Math.max(...after), "the event is repeated under the dialogue shot").toBeLessThan(
      steady + 2,
    );
    const mean = after.reduce((sum, level) => sum + level, 0) / after.length;
    expect(mean - steady).toBeGreaterThan(LIMITS.sceneSoundUnderSpeechDb - 3);
    expect(mean - steady).toBeLessThan(LIMITS.sceneSoundUnderSpeechDb + 2);
    // It fades out with the film.
    expect(levels.at(-1) ?? 0).toBeLessThan(mean - 3);
  });

  it("is not put off by a recognizer that makes up a word for the sound: the third settles it", async () => {
    const test = await startTestRun(sandbox, {
      soundHeardAs: [{ model: RECOGNIZER_B, text: "Bye." }],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    expect(verdicts(result.manifest, "sound.no_speech")).toEqual(["pass"]);
    expect(await fileExists(join(result.runDir, BED))).toBe(true);
    expect(test.world.count({ capability: "stt", model: TIE_BREAK })).toBe(1);
  });
});

describe("AC-24 scene sound never fails a run", () => {
  const speechInClip: Scenario = { clips: { [SILENT_PRIMARY]: { rest: { sound: "speech" } } } };
  const noSoundInClip: Scenario = { clips: { [SILENT_PRIMARY]: { rest: { sound: "none" } } } };

  it("leaves the bed out when somebody talks in the clip's sound", async () => {
    const test = await startTestRun(sandbox, speechInClip);
    const result = await test.run({ idea: QUOTED_IDEA });
    await expectNoBed(test, result);
    expect(verdicts(result.manifest, "sound.no_speech")).toEqual(["warn"]);
    expect(await fileExists(join(result.runDir, BED))).toBe(false);
    // The clip itself is fine and is not made again for its sound.
    expect(test.world.count({ capability: "video", videoKind: "image_to_video" })).toBe(1);
  });

  it("leaves the bed out when the clip comes back with no sound", async () => {
    const test = await startTestRun(sandbox, noSoundInClip);
    const result = await test.run({ idea: QUOTED_IDEA });
    await expectNoBed(test, result);
    expect(verdicts(result.manifest, "sound.no_speech")).toEqual(["warn"]);
    expect(await fileExists(join(result.runDir, BED))).toBe(false);
    expect(test.world.count({ capability: "video", videoKind: "image_to_video" })).toBe(1);
  });

  it("rebuilds the film without the bed when the line is lost under it", async () => {
    // Both recognizers lose the line whenever there is sound around it.
    const test = await startTestRun(sandbox, {
      mishear: [
        { model: RECOGNIZER_A, take: 1, text: MISHEARD, underSound: true },
        { model: RECOGNIZER_B, take: 1, text: MISHEARD, underSound: true },
      ],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    await expectNoBed(test, result);
    // The first film had the bed and failed its check; the second passed.
    expect(verdicts(result.manifest, "final.verbatim")).toEqual(["fail", "pass"]);
    expect(test.world.count({ capability: "video" })).toBe(2);
  });

  it("makes a silent first shot when the run asks for no sound", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA, sceneSound: false });
    await expectNoBed(test, result);
    const silent = test.world.select({ capability: "video", videoKind: "image_to_video" });
    expect(silent.map((call) => call.video?.sound)).toEqual([false]);
    expect(verdicts(result.manifest, "sound.no_speech")).toEqual([]);
  });
});
