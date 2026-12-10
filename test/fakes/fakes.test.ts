/**
 * Self-test of the fake providers. The acceptance tests are only as good as
 * the fakes under them, so the fakes are tested on their own, and this file
 * must pass before any implementation exists.
 */
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DialogueKeyframeJudgeSchema,
  EstablishingKeyframeJudgeSchema,
  LIMITS,
  LipJudgeSchema,
  PronunciationJudgeSchema,
  ProviderError,
  ScriptOutputGeneratedSchema,
  ScriptOutputQuotedSchema,
} from "../../src/contracts/index.js";
import { buildFinalLike } from "../support/final-like.js";
import {
  detectBlack,
  detectFreeze,
  endDropDb,
  levelsDb,
  measureLoudness,
  probe,
} from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import {
  createFakeWorld,
  DEFAULT_GENERATED_LINE,
  FAKE_PRICES,
  SCENE_EVENT_AT,
  type Scenario,
  SPEECH_LINK_LIFETIME_MS,
  TALKING_TRIM_SEC,
} from "./world.js";

const LINE = "Meet me at the old lighthouse before midnight";
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "itv-fakes-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function world(scenario: Scenario = {}, now?: () => Date) {
  return createFakeWorld({ models: TEST_MODELS, scenario, ...(now ? { now } : {}) });
}

/** Makes a take and writes it to a file; `url` is the link that came with it. */
async function take(
  w: ReturnType<typeof world>,
  name: string,
  text = LINE,
): Promise<{ path: string; url: string; expiresAt: string }> {
  const response = await w.gateway.tts.synthesize({
    model: TEST_MODELS.speech,
    voice: TEST_MODELS.voices.female[0],
    text,
    attempt: 1,
  });
  expect(response.format).toBe("wav");
  const path = join(dir, name);
  await writeFile(path, response.audio);
  return { path, url: response.remoteUrl, expiresAt: response.remoteUrlExpiresAt };
}

async function takeFile(w: ReturnType<typeof world>, name: string, text = LINE): Promise<string> {
  return (await take(w, name, text)).path;
}

describe("fake speech and recognizers", () => {
  it("a recognizer hears the words of a take and when they were spoken", async () => {
    const w = world();
    const path = await takeFile(w, "roundtrip.wav");

    const a = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    expect(a.text).toBe(LINE);
    expect(a.words.map((word) => word.text)).toEqual(LINE.split(" "));
    expect(a.words[0]?.startSec).toBeCloseTo(0.05, 1);
    expect(a.words.at(-1)?.endSec).toBeCloseTo(0.05 + 8 * 0.32, 1);

    // The second recognizer formats its text differently, as real ones do.
    const b = await w.gateway.stt.transcribe({ model: RECOGNIZER_B, audioPath: path });
    expect(b.text).toBe("meet me at the old lighthouse before midnight.");

    // Like a real take, it has almost no silence after its last word.
    const info = await probe(path);
    expect(info.durationSec).toBeCloseTo(0.05 + 8 * 0.32 + 0.03, 2);
  });

  it("a normal take ends quiet although hardly any silence follows its last word", async () => {
    const w = world();
    const path = await takeFile(w, "normal.wav");
    const heard = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    const info = await probe(path);
    expect(info.durationSec - (heard.words.at(-1)?.endSec ?? 0)).toBeLessThan(0.1);
    expect(await endDropDb(path, LIMITS.truncationWindowSec)).toBeGreaterThan(
      LIMITS.truncationMinDropDb + 3,
    );
  });

  it("a complete take with no silence at all after its sound still ends quiet enough", async () => {
    const w = world({ takes: { calls: [{ tailSilenceSec: 0 }] } });
    const path = await takeFile(w, "no-tail.wav");
    const drop = await endDropDb(path, LIMITS.truncationWindowSec);
    expect(drop).toBeGreaterThan(LIMITS.truncationMinDropDb + 2);
    // It is the hard case on purpose: not far above the limit.
    expect(drop).toBeLessThan(LIMITS.truncationMinDropDb + 6);
  });

  it("a take that was cut off ends loud, and still has all its words", async () => {
    const w = world({ takes: { calls: [{ cutOff: true }] } });
    const path = await takeFile(w, "cut.wav");
    const heard = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    expect(heard.text).toBe(LINE);
    expect(await endDropDb(path, LIMITS.truncationWindowSec)).toBeLessThan(
      LIMITS.truncationMinDropDb - 3,
    );
  });

  it("a take comes with a link that works for a day", async () => {
    const start = new Date("2026-12-10T10:00:00.000Z");
    const w = world({}, () => start);
    const first = await take(w, "linked-1.wav");
    const second = await take(w, "linked-2.wav");
    expect(first.url).toMatch(/^https:\/\//);
    expect(second.url).not.toBe(first.url);
    expect(Date.parse(first.expiresAt) - start.getTime()).toBe(SPEECH_LINK_LIFETIME_MS);
    expect(w.select({ capability: "tts" }).map((call) => call.tts?.remoteUrl)).toEqual([
      first.url,
      second.url,
    ]);
  });

  it("a mishear rule changes one recognizer, for one take, a set number of times", async () => {
    const wrong = "meet me at the cold lighthouse before midnight";
    const w = world({ mishear: [{ model: RECOGNIZER_A, take: 1, text: wrong, times: 1 }] });
    const path = await takeFile(w, "mishear.wav");

    const first = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    const other = await w.gateway.stt.transcribe({ model: RECOGNIZER_B, audioPath: path });
    const second = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    expect(first.text).toBe(wrong);
    expect(other.text).toBe("meet me at the old lighthouse before midnight.");
    expect(second.text).toBe(LINE);
  });

  it("different takes are told apart", async () => {
    const w = world();
    const first = await takeFile(w, "take1.wav", "first words here");
    const second = await takeFile(w, "take2.wav", "second words over there");
    const a = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: first });
    const b = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: second });
    expect(a.text).toBe("first words here");
    expect(b.text).toBe("second words over there");
    expect(w.select({ capability: "stt" }).map((call) => call.stt?.takesHeard)).toEqual([[1], [2]]);
  });

  it("speech is still heard, at the right time, inside a finished video file", async () => {
    const w = world();
    const built = await buildFinalLike({
      dir,
      name: "final-like",
      take: w.speak(LINE),
      establishingSec: 5,
    });

    const info = await probe(built.path);
    expect(info.video).toMatchObject({
      codec: "h264",
      pixelFormat: "yuv420p",
      width: 720,
      height: 1280,
    });
    expect(info.video?.fps).toBeCloseTo(30, 3);
    expect(info.audio?.codec).toBe("aac");
    expect(Math.abs((info.video?.durationSec ?? 0) - (info.audio?.durationSec ?? 0))).toBeLessThan(
      LIMITS.maxAvDiffSec,
    );

    const loudness = await measureLoudness(built.path);
    expect(Math.abs(loudness.integratedLufs - LIMITS.targetLufs)).toBeLessThan(
      LIMITS.lufsTolerance,
    );
    expect(loudness.truePeakDbtp).toBeLessThanOrEqual(LIMITS.maxTruePeakDbtp);

    const heard = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: built.path });
    expect(heard.text).toBe(LINE);
    const expectedStart = built.dialogue.startSec + LIMITS.leadInSec + 0.05;
    expect(Math.abs((heard.words[0]?.startSec ?? 0) - expectedStart)).toBeLessThan(0.08);
    expect(heard.words.at(-1)?.endSec ?? 0).toBeLessThan(built.dialogue.endSec);
  });

  it("a file with no sound has no words", async () => {
    const w = world();
    const built = await buildFinalLike({
      dir,
      name: "silent",
      take: w.speak(LINE),
      establishingSec: 3,
      noAudio: true,
    });
    const heard = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: built.path });
    expect(heard.text).toBe("");
    expect(heard.words).toEqual([]);
  });
});

describe("fake image model", () => {
  it("returns a 9:16 image by default and the planned size otherwise", async () => {
    const w = world({ images: { calls: [undefined, { width: 1024, height: 1024 }] } });
    const request = {
      model: TEST_MODELS.keyframes,
      prompt: "portrait",
      aspectRatio: "9:16",
      attempt: 1,
    } as const;

    const good = await w.gateway.image.generate(request);
    const goodPath = join(dir, "good.png");
    await writeFile(goodPath, good.image);
    // The size the real keyframe model returns: 9:16 only to within 1%.
    const size = (await probe(goodPath)).video;
    expect(size).toMatchObject({ width: 768, height: 1376 });
    expect(Math.abs(768 / 1376 / (9 / 16) - 1)).toBeLessThan(LIMITS.aspectTolerance);
    // No cost is reported for images: the pipeline has to use its estimate.
    expect(good.costUsd).toBeNull();

    const square = await w.gateway.image.generate(request);
    const squarePath = join(dir, "square.png");
    await writeFile(squarePath, square.image);
    expect((await probe(squarePath)).video).toMatchObject({ width: 1024, height: 1024 });
  });
});

describe("fake video models", () => {
  const model = TEST_MODELS.dialogueClip.primary;
  const silentModel = TEST_MODELS.establishingClip.primary;

  async function keyframe(): Promise<string> {
    const w = world();
    const image = await w.gateway.image.generate({
      model: TEST_MODELS.keyframes,
      prompt: "portrait",
      aspectRatio: "9:16",
      attempt: 1,
    });
    const path = join(dir, "keyframe.png");
    await writeFile(path, image.image);
    return path;
  }

  async function clip(scenario: Scenario, name: string, kind: "audio_driven" | "image_to_video") {
    const w = world(scenario);
    const imagePath = await keyframe();
    const base = { imagePath, aspectRatio: "9:16", quality: "draft", attempt: 1 } as const;
    let expectedSec = 4;
    let response: Awaited<ReturnType<typeof w.gateway.video.generate>>;
    if (kind === "audio_driven") {
      const audio = await take(w, `${name}.wav`);
      expectedSec = (await probe(audio.path)).durationSec - TALKING_TRIM_SEC;
      response = await w.gateway.video.generate({
        ...base,
        kind,
        model,
        audioPath: audio.path,
        audioUrl: audio.url,
        durationSec: expectedSec,
      });
    } else {
      response = await w.gateway.video.generate({
        ...base,
        kind,
        model: silentModel,
        prompt: "waves",
        durationSec: expectedSec,
        sound: false,
      });
    }
    const path = join(dir, `${name}.mp4`);
    await writeFile(path, response.video);
    return { w, path, expectedSec, response };
  }

  it("a silent clip is close to 9:16, moving, not black, as long as requested, with a thumbnail", async () => {
    const { path, expectedSec, response } = await clip({}, "silent-clip", "image_to_video");
    const info = await probe(path);
    // What the real silent model returns at its lowest resolution.
    expect(info.video).toMatchObject({ codec: "h264", width: 400, height: 736 });
    expect(info.video?.fps).toBeCloseTo(24, 2);
    expect(Math.abs(400 / 736 / (9 / 16) - 1)).toBeGreaterThan(0.01);
    expect(Math.abs(400 / 736 / (9 / 16) - 1)).toBeLessThan(LIMITS.aspectTolerance);
    // A still image rides along as a second video stream.
    expect(info.streamTypes).toEqual(["video", "video"]);
    expect(info.attachedPictures).toBe(1);
    expect(info.audioStreams).toBe(0);
    expect(info.durationSec).toBeCloseTo(expectedSec, 1);
    expect(await detectBlack(path, LIMITS.maxBlackSec)).toEqual([]);
    expect(await detectFreeze(path, 1)).toEqual([]);
    expect(response.costUsd).toBeCloseTo(FAKE_PRICES.imageToVideoPerSec * expectedSec, 6);
    expect(response.remoteUrl).toMatch(/^https:\/\/fake\.invalid\//);
  });

  it("a talking clip carries the audio it was given, a little shorter, with the audio stream first", async () => {
    const { w, path, expectedSec } = await clip({}, "talking", "audio_driven");
    const info = await probe(path);
    expect(info.streamTypes).toEqual(["audio", "video"]);
    expect(info.video).toMatchObject({ codec: "h264", width: 360, height: 640 });
    expect(info.video?.fps).toBeCloseTo(25, 2);
    expect(info.durationSec).toBeCloseTo(expectedSec, 1);
    const heard = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    expect(heard.text).toBe(LINE);
    const call = w.select({ capability: "video" })[0];
    expect(call?.video).toMatchObject({ quality: "draft" });
    expect(call?.video?.audioUrl).toMatch(/^https:\/\//);
  });

  it("the talking model takes the audio only as the link that came with the take", async () => {
    let clock = new Date("2026-12-10T10:00:00.000Z");
    const w = world({}, () => clock);
    const imagePath = await keyframe();
    const audio = await take(w, "link-take.wav");
    const other = await take(w, "link-other.wav", "some other words entirely");
    const request = {
      kind: "audio_driven",
      model,
      imagePath,
      aspectRatio: "9:16",
      quality: "draft",
      attempt: 1,
      audioPath: audio.path,
      audioUrl: audio.url,
      durationSec: 2.6,
    } as const;
    const refused = async (change: Partial<typeof request>): Promise<string> => {
      const error = await w.gateway.video
        .generate({ ...request, ...change })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ kind: "rejected" });
      return (error as Error).message;
    };

    // The audio itself, as a data URL or a local path: refused, as by the real model.
    expect(await refused({ audioUrl: "data:audio/wav;base64,UklGRg==" })).toMatch(/HTTPS/);
    expect(await refused({ audioUrl: `file://${audio.path}` })).toMatch(/HTTPS/);
    // A link nobody handed out.
    await refused({ audioUrl: "https://example.invalid/take.wav" });
    // The link of another take: it does not serve the file the pipeline checked.
    await refused({ audioUrl: other.url });
    // A copy of the take with silence added is not what the link serves either.
    const padded = join(dir, "link-padded.wav");
    await copyFile(other.path, padded);
    await refused({ audioPath: padded });

    const ok = await w.gateway.video.generate(request);
    expect(ok.video.byteLength).toBeGreaterThan(0);

    // A day later the link has run out.
    clock = new Date(clock.getTime() + SPEECH_LINK_LIFETIME_MS + 1000);
    expect(await refused({})).toMatch(/run out/);
    expect(w.select({ capability: "video" }).map((call) => call.outcome)).toEqual([
      "error",
      "error",
      "error",
      "error",
      "error",
      "ok",
      "error",
    ]);
  });

  it("a clip asked for sound has an even bed with one louder event, and no words in it", async () => {
    const w = world();
    const imagePath = await keyframe();
    const response = await w.gateway.video.generate({
      kind: "image_to_video",
      model: silentModel,
      imagePath,
      aspectRatio: "9:16",
      quality: "draft",
      attempt: 1,
      prompt: "waves",
      durationSec: 5,
      sound: true,
    });
    const path = join(dir, "with-sound.mp4");
    await writeFile(path, response.video);
    // As the real model returns it: the picture, the sound, the thumbnail.
    expect((await probe(path)).streamTypes).toEqual(["video", "audio", "video"]);
    expect(w.select({ capability: "video" })[0]?.video?.sound).toBe(true);

    const levels = await levelsDb(path, 0.25);
    const eventAt = Math.floor((SCENE_EVENT_AT * 5 + 0.1) / 0.25);
    const bed = levels.filter((_level, index) => Math.abs(index - eventAt) > 2);
    expect(Math.max(...bed) - Math.min(...bed)).toBeLessThan(6);
    expect(Math.min(...bed)).toBeGreaterThan(-46);
    expect(Math.max(...bed)).toBeLessThan(-32);
    expect((levels[eventAt] ?? -120) - Math.max(...bed)).toBeGreaterThan(8);

    // Each recognizer has its own way of saying "that is not speech".
    const a = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: path });
    const b = await w.gateway.stt.transcribe({ model: RECOGNIZER_B, audioPath: path });
    const c = await w.gateway.stt.transcribe({
      model: TEST_MODELS.recognizerTieBreak,
      audioPath: path,
    });
    expect(a.text).toBe("[noise]");
    expect(a.words.map((word) => word.text)).toEqual(["[noise]"]);
    expect(b.text).toBe("*sigh*");
    expect(c.text).toBe("");
    expect(c.words).toEqual([]);
  });

  it("a clip planned with no sound, or with somebody talking, is what the plan says", async () => {
    for (const [sound, expected] of [
      ["none", null],
      ["speech", "there is somebody talking back there"],
    ] as const) {
      const w = world({ clips: { [silentModel]: { rest: { sound } } } });
      const response = await w.gateway.video.generate({
        kind: "image_to_video",
        model: silentModel,
        imagePath: await keyframe(),
        aspectRatio: "9:16",
        quality: "draft",
        attempt: 1,
        prompt: "waves",
        durationSec: 4,
        sound: true,
      });
      const path = join(dir, `sound-${sound}.mp4`);
      await writeFile(path, response.video);
      if (expected === null) {
        expect((await probe(path)).audioStreams).toBe(0);
        continue;
      }
      for (const recognizer of [RECOGNIZER_A, RECOGNIZER_B, TEST_MODELS.recognizerTieBreak]) {
        const heard = await w.gateway.stt.transcribe({ model: recognizer, audioPath: path });
        expect(heard.text.toLowerCase()).toContain(expected);
      }
    }
  });

  it("a line over a bed of scene sound is heard as it was spoken, with a note beside it", async () => {
    const wrong = "meet me at the cold lighthouse before midnight";
    const w = world({
      soundHeardAs: [{ model: RECOGNIZER_B, text: "Bye." }],
      mishear: [{ model: TEST_MODELS.recognizerTieBreak, take: 1, text: wrong, underSound: true }],
    });
    const clip = await w.gateway.video.generate({
      kind: "image_to_video",
      model: silentModel,
      imagePath: await keyframe(),
      aspectRatio: "9:16",
      quality: "draft",
      attempt: 1,
      prompt: "waves",
      durationSec: 12,
      sound: true,
    });
    const bedPath = join(dir, "bed-source.mp4");
    await writeFile(bedPath, clip.video);
    const take = w.speak(LINE);
    const plain = await buildFinalLike({ dir, name: "no-bed", take, establishingSec: 5 });
    const built = await buildFinalLike({
      dir,
      name: "with-bed",
      take,
      establishingSec: 5,
      bedPath,
    });

    // The bed does not move the film's loudness, and it is there from the start.
    const loudness = await measureLoudness(built.path);
    expect(Math.abs(loudness.integratedLufs - LIMITS.targetLufs)).toBeLessThan(
      LIMITS.lufsTolerance,
    );
    const levels = await levelsDb(built.path, 0.1);
    expect(Math.min(...levels.slice(2, 45))).toBeGreaterThan(-55);
    expect(Math.max(...(await levelsDb(plain.path, 0.1)).slice(2, 45))).toBeLessThan(-60);

    const a = await w.gateway.stt.transcribe({ model: RECOGNIZER_A, audioPath: built.path });
    expect(a.text).toContain(LINE);
    expect(a.text.startsWith("[noise] ")).toBe(true);
    // The note comes with a time of its own, long before the line.
    expect(a.words[0]).toMatchObject({ text: "[noise]" });
    expect(a.words[0]?.startSec ?? 9).toBeLessThan(1);
    const spoken = a.words.filter((word) => !word.text.startsWith("["));
    expect(spoken.map((word) => word.text)).toEqual(LINE.split(" "));
    const expectedStart = built.dialogue.startSec + LIMITS.leadInSec + 0.05;
    expect(Math.abs((spoken[0]?.startSec ?? 0) - expectedStart)).toBeLessThan(0.08);

    // A recognizer that makes up words for sound alone does not do it in a film.
    const b = await w.gateway.stt.transcribe({ model: RECOGNIZER_B, audioPath: built.path });
    expect(b.text).toContain("*sigh*");
    expect(b.text).not.toContain("Bye");
    const alone = await w.gateway.stt.transcribe({ model: RECOGNIZER_B, audioPath: bedPath });
    expect(alone.text).toContain("Bye.");

    // A recognizer told to lose the line under sound loses it there only.
    const tieBreak = TEST_MODELS.recognizerTieBreak;
    const under = await w.gateway.stt.transcribe({ model: tieBreak, audioPath: built.path });
    const clean = await w.gateway.stt.transcribe({ model: tieBreak, audioPath: plain.path });
    expect(under.text).toBe(wrong);
    expect(clean.text).toBe(LINE);
  });

  it("planned defects are real defects", async () => {
    const black = await clip(
      { clips: { [model]: { rest: { look: "black" } } } },
      "black",
      "audio_driven",
    );
    expect((await detectBlack(black.path, LIMITS.maxBlackSec)).length).toBeGreaterThan(0);

    const frozen = await clip(
      { clips: { [model]: { rest: { look: "frozen" } } } },
      "frozen",
      "audio_driven",
    );
    expect(await detectBlack(frozen.path, LIMITS.maxBlackSec)).toEqual([]);
    const freezes = await detectFreeze(frozen.path, 1);
    expect(freezes.length).toBeGreaterThan(0);

    const wide = await clip(
      { clips: { [model]: { rest: { landscape: true } } } },
      "wide",
      "audio_driven",
    );
    expect((await probe(wide.path)).video).toMatchObject({ width: 640, height: 360 });

    const short = await clip(
      { clips: { [model]: { rest: { durationDeltaSec: -1.5 } } } },
      "short",
      "audio_driven",
    );
    expect((await probe(short.path)).durationSec).toBeCloseTo(short.expectedSec - 1.5, 1);
  });
});

describe("faults, costs and model output", () => {
  it("a planned provider error is a ProviderError and costs nothing", async () => {
    const w = world({ takes: { calls: [{ error: { kind: "transport", retryAfterSec: 2 } }] } });
    const request = {
      model: TEST_MODELS.speech,
      voice: TEST_MODELS.voices.female[0],
      text: LINE,
      attempt: 1,
    };
    const error = await w.gateway.tts.synthesize(request).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: "transport", retryAfterSec: 2 });
    expect(w.calls[0]).toMatchObject({ outcome: "error", costUsd: 0 });

    // The next call is not planned to fail.
    await w.gateway.tts.synthesize(request);
    expect(w.calls[1]).toMatchObject({ outcome: "ok", costUsd: FAKE_PRICES.tts });
    expect(w.totalCostUsd()).toBeCloseTo(FAKE_PRICES.tts, 6);
  });

  it("a planned crash is a plain Error", async () => {
    const w = world({ images: { calls: [{ crash: "simulated crash" }] } });
    const error = await w.gateway.image
      .generate({ model: TEST_MODELS.keyframes, prompt: "x", aspectRatio: "9:16", attempt: 1 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ProviderError);
    expect(w.calls[0]?.outcome).toBe("crash");
  });

  it("default model output is valid for every task", async () => {
    const w = world();
    const ask = (
      task: Parameters<typeof w.gateway.llm.generateObject>[0]["task"],
      schema: Parameters<typeof w.gateway.llm.generateObject>[0]["schema"],
    ) => w.gateway.llm.generateObject({ task, model: TEST_MODELS.judge, prompt: "p", schema });

    const quoted = await ask("script", ScriptOutputQuotedSchema);
    expect(ScriptOutputQuotedSchema.safeParse(quoted.object).success).toBe(true);
    expect(quoted.object).not.toHaveProperty("line");

    const generated = await ask("script", ScriptOutputGeneratedSchema);
    expect(ScriptOutputGeneratedSchema.parse(generated.object).line).toBe(DEFAULT_GENERATED_LINE);

    for (const [task, schema] of [
      ["pronunciation_judge", PronunciationJudgeSchema],
      ["establishing_keyframe_judge", EstablishingKeyframeJudgeSchema],
      ["dialogue_keyframe_judge", DialogueKeyframeJudgeSchema],
      ["lip_judge", LipJudgeSchema],
    ] as const) {
      const response = await ask(task, schema);
      expect(schema.safeParse(response.object).success, task).toBe(true);
    }
    expect(w.count({ capability: "llm" })).toBe(6);
    expect(
      w.select({ task: "script" }).map((call) => call.llm?.schemaKeys.includes("line")),
    ).toEqual([false, true]);
  });

  it("scenario overrides reach the planned call only", async () => {
    const w = world({
      lipJudge: { calls: [{ mouthShapeChanges: "no" }] },
      generatedLines: ["Read the record", "Second try at a clean line for the test"],
    });
    const lip = () =>
      w.gateway.llm.generateObject({
        task: "lip_judge",
        model: TEST_MODELS.judge,
        prompt: "p",
        schema: LipJudgeSchema,
      });
    expect(LipJudgeSchema.parse((await lip()).object).mouthShapeChanges).toBe("no");
    expect(LipJudgeSchema.parse((await lip()).object).mouthShapeChanges).toBe("yes");

    const script = () =>
      w.gateway.llm.generateObject({
        task: "script",
        model: TEST_MODELS.script,
        prompt: "p",
        schema: ScriptOutputGeneratedSchema,
      });
    expect(ScriptOutputGeneratedSchema.parse((await script()).object).line).toBe("Read the record");
    expect(ScriptOutputGeneratedSchema.parse((await script()).object).line).toBe(
      "Second try at a clean line for the test",
    );
    expect(ScriptOutputGeneratedSchema.parse((await script()).object).line).toBe(
      DEFAULT_GENERATED_LINE,
    );
  });

  it("preflight reports what the scenario plans", async () => {
    expect(await world().gateway.preflight(TEST_MODELS)).toEqual([]);
    const problems = [{ kind: "unknown_model", detail: "nope/none" }] as const;
    expect(await world({ preflight: problems }).gateway.preflight(TEST_MODELS)).toEqual(problems);
  });
});
