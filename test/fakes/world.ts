/**
 * Deterministic stand-ins for every provider, driven by a scenario.
 *
 * A `FakeWorld` is one consistent pretend reality: its speech model makes
 * takes, its recognizers hear what is really in an audio file, its video
 * models render real mp4 files with ffmpeg. Every call is written to
 * `world.calls`, which is what the acceptance tests assert on.
 *
 * Defaults describe a world where everything works. A scenario changes
 * individual calls: the nth take is cut short, one recognizer mishears a
 * take, a video model refuses a request, and so on.
 *
 * The defaults also copy what the real providers were seen to do on
 * 2026-12-10 (SPEC.md, section 11), where that differs from the obvious:
 * a take has almost no silence after its last word and comes with a link; the
 * talking model takes the audio only as that link, returns a clip a little
 * shorter than the audio, at 25 fps, with the audio stream first; the silent
 * model returns 400 x 736 at 24 fps with a thumbnail as a second video
 * stream; keyframes are 768 x 1376. Asked for sound, the silent model adds a
 * quiet, even bed with one louder event in it; a recognizer given that sound
 * alone writes a note about it, not words.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  type DialogueKeyframeJudge,
  type EstablishingKeyframeJudge,
  type ImageRequest,
  type ImageResponse,
  type LipJudge,
  type LlmRequest,
  type LlmResponse,
  type LlmTask,
  type ModelConfig,
  type PreflightProblem,
  type PronunciationJudge,
  ProviderError,
  type ProviderErrorKind,
  type ProviderGateway,
  type SttRequest,
  type SttResponse,
  type TtsRequest,
  type TtsResponse,
  type VideoRequest,
  type VideoResponse,
  type Word,
} from "../../src/contracts/index.js";
import { FFMPEG, FFPROBE, runOrThrow } from "../support/media.js";
import { analyzeAudio, synthesizeTake } from "./audio.js";
import { encodePng } from "./png.js";

export const FAKE_PRICES = {
  llm: 0.01,
  tts: 0.03,
  stt: 0.004,
  image: 0.04,
  audioDrivenPerSec: 0.05,
  imageToVideoPerSec: 0.03,
} as const;

/** Ten words, no digits, symbols, abbreviations or heteronyms. */
/** How much of the quiet end of the audio the fake talking model leaves out. */
export const TALKING_TRIM_SEC = 0.05;

/** The fake scene sound: an even bed, and one event that starts this far into the clip. */
export const SCENE_EVENT_AT = 0.6;
export const SCENE_EVENT_SEC = 0.4;
/** How much louder than the bed the event is, as a factor: 5 is 14 dB. */
const SCENE_EVENT_GAIN = 5;
/** Puts the bed near -38 dBFS, about as loud as the real models' scene sound. */
const SCENE_BED_GAIN = 1;

export const DEFAULT_GENERATED_LINE =
  "The lanterns are lit and the harbor is finally quiet tonight";

export interface Fault {
  /** The call throws a `ProviderError` of this kind. */
  error?: { kind: ProviderErrorKind; message?: string; retryAfterSec?: number };
  /** The call throws a plain `Error`, the way a crash would. */
  crash?: string;
}

/** What the nth call does: `calls[n - 1]`, else `rest`, else the default. */
export interface Plan<T> {
  calls?: readonly (T | undefined)[];
  rest?: T;
}

export interface TakePlan extends Fault {
  /** Speaking rate. Default 0.32 s per word. */
  secPerWord?: number;
  /** Silence before the first word. Default 0.05 s. */
  leadSilenceSec?: number;
  /** Silence after the last word. Default 0.03 s, as short as a real take's. */
  tailSilenceSec?: number;
  /**
   * The take stops at full level in the middle of its sound, with no decay
   * and no silence after it: it was cut off.
   */
  cutOff?: boolean;
}

export interface ImagePlan extends Fault {
  width?: number;
  height?: number;
}

export interface ClipPlan extends Fault {
  /** `moving` is a normal clip. Default `moving`. */
  look?: "moving" | "black" | "frozen";
  /** Render 16:9 instead of 9:16. */
  landscape?: boolean;
  /** Added to the expected duration; negative makes the clip too short. */
  durationDeltaSec?: number;
  /**
   * What the clip's sound is when the request asks for sound. `scene`
   * (default): a quiet, even bed with one louder event. `none`: the model
   * returns no sound all the same. `speech`: somebody talks in it.
   */
  sound?: "scene" | "none" | "speech";
}

export interface MishearRule {
  /** Recognizer slug. */
  model: string;
  /** Take number: 1 for the first take the speech model made, and so on. */
  take: number;
  /** What this recognizer reports instead of the words spoken. */
  text: string;
  /** How many times the rule applies. Default: every time. */
  times?: number;
  /**
   * The rule applies only when the take is heard with other sound around it,
   * as in a film with a bed of scene sound: the recognizer loses the line
   * under the bed, and hears it right in a film without one.
   */
  underSound?: boolean;
}

/**
 * What a recognizer writes for sound that is not speech, instead of its usual
 * note, when it is given that sound alone, with no voice in the file. Real
 * recognizers made up words for scene sound alone, not for a film.
 */
export interface SoundRule {
  /** Recognizer slug. */
  model: string;
  /** Words here are words the recognizer made up: it wrote them, nobody said them. */
  text: string;
}

export interface Scenario {
  /** Fields merged over the default script output, per script call. */
  script?: Plan<Record<string, unknown>>;
  /** The line the script model writes on its nth call, when asked for one. */
  generatedLines?: readonly string[];
  pronunciationJudge?: Plan<Partial<PronunciationJudge>>;
  establishingKeyframeJudge?: Plan<Partial<EstablishingKeyframeJudge>>;
  dialogueKeyframeJudge?: Plan<Partial<DialogueKeyframeJudge>>;
  lipJudge?: Plan<Partial<LipJudge>>;
  /** Faults for model calls, per task. */
  llmFaults?: Partial<Record<LlmTask, Plan<Fault>>>;
  takes?: Plan<TakePlan>;
  mishear?: readonly MishearRule[];
  soundHeardAs?: readonly SoundRule[];
  images?: Plan<ImagePlan>;
  /** Clip plans per video model slug, counted per model. */
  clips?: Readonly<Record<string, Plan<ClipPlan>>>;
  preflight?: readonly PreflightProblem[];
}

export type Capability = "llm" | "tts" | "stt" | "image" | "video";

export interface FakeCall {
  seq: number;
  capability: Capability;
  model: string;
  outcome: "ok" | "error" | "crash";
  /** What `estimateCostUsd` returns for this request. */
  estimateUsd: number;
  /** What the call cost. A call that throws costs nothing. */
  costUsd: number;
  llm?: {
    task: LlmTask;
    prompt: string;
    system: string | undefined;
    /** Top-level property names of the requested output schema. */
    schemaKeys: string[];
    mediaCount: number;
    object?: unknown;
  };
  tts?: {
    take: number;
    text: string;
    voice: string;
    attempt: number;
    /** The link returned with the take; empty when the call failed. */
    remoteUrl: string;
  };
  stt?: { audioPath: string; audioSha256: string; takesHeard: number[]; text: string };
  image?: { prompt: string; attempt: number; width: number; height: number };
  video?: {
    kind: VideoRequest["kind"];
    attempt: number;
    durationSec: number;
    quality: VideoRequest["quality"];
    imagePath: string;
    audioPath: string | undefined;
    audioUrl: string | undefined;
    /** SHA-256 of the file at `audioPath` when the call was made. */
    audioSha256: string | undefined;
    /** Whether the request asked for the sound of the scene. */
    sound: boolean | undefined;
  };
}

export interface CallFilter {
  capability?: Capability;
  model?: string;
  task?: LlmTask;
  videoKind?: VideoRequest["kind"];
  outcome?: FakeCall["outcome"];
}

export interface FakeWorldOptions {
  models: ModelConfig;
  scenario?: Scenario;
  ffmpegPath?: string;
  ffprobePath?: string;
  /** The world's clock: links to takes run out by it. Default: the real time. */
  now?: () => Date;
}

/** How long the link to a take works, as with the real speech model. */
export const SPEECH_LINK_LIFETIME_MS = 24 * 60 * 60 * 1000;

const GOOD_ESTABLISHING_KEYFRAME: EstablishingKeyframeJudge = {
  onePersonIsSubject: "yes",
  noRenderedText: "yes",
  matchesCharacterAndSetting: "yes",
  noAnatomicalDefects: "yes",
  notes: "",
};

const GOOD_DIALOGUE_KEYFRAME: DialogueKeyframeJudge = {
  ...GOOD_ESTABLISHING_KEYFRAME,
  faceFullyVisible: "yes",
  faceRoughlyFrontal: "yes",
  mouthClosed: "yes",
};

const GOOD_LIP: LipJudge = { sameFaceThroughout: "yes", mouthShapeChanges: "yes", notes: "" };

const GOOD_PRONUNCIATION: PronunciationJudge = {
  anyWordMispronounced: "no",
  words: [],
  notes: "",
};

const IMAGE_COLOURS: readonly (readonly [number, number, number])[] = [
  [58, 110, 165],
  [165, 110, 58],
  [90, 140, 90],
];

function pick<T>(plan: Plan<T> | undefined, n: number): T | undefined {
  return plan?.calls?.[n - 1] ?? plan?.rest;
}

function schemaKeys(schema: z.ZodType): string[] {
  try {
    const json = z.toJSONSchema(schema) as { properties?: Record<string, unknown> };
    return Object.keys(json.properties ?? {});
  } catch {
    return [];
  }
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export class FakeWorld {
  readonly calls: FakeCall[] = [];
  /** Every take the speech model has made, by take number. */
  readonly takes = new Map<number, { text: string; voice: string }>();
  readonly gateway: ProviderGateway;

  private readonly models: ModelConfig;
  private readonly scenario: Scenario;
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;
  private readonly counters = new Map<string, number>();
  private readonly mishearLeft: number[];
  private readonly now: () => Date;
  /** Every link the speech model has handed out: what it serves, and until when. */
  private readonly speechLinks = new Map<string, { sha256: string; expiresAtMs: number }>();

  constructor(options: FakeWorldOptions) {
    this.models = options.models;
    this.scenario = options.scenario ?? {};
    this.ffmpegPath = options.ffmpegPath ?? FFMPEG;
    this.ffprobePath = options.ffprobePath ?? FFPROBE;
    this.now = options.now ?? (() => new Date());
    this.mishearLeft = (this.scenario.mishear ?? []).map(
      (rule) => rule.times ?? Number.POSITIVE_INFINITY,
    );

    this.gateway = {
      name: "fake",
      llm: {
        estimateCostUsd: () => FAKE_PRICES.llm,
        generateObject: (request) => this.generateObject(request),
      },
      tts: {
        estimateCostUsd: () => FAKE_PRICES.tts,
        synthesize: (request) => this.synthesize(request),
      },
      stt: {
        estimateCostUsd: () => FAKE_PRICES.stt,
        transcribe: (request) => this.transcribe(request),
      },
      image: {
        estimateCostUsd: () => FAKE_PRICES.image,
        generate: (request) => this.generateImage(request),
      },
      video: {
        estimateCostUsd: (request) => this.videoPrice(request),
        generate: (request) => this.generateVideo(request),
      },
      preflight: async () => [...(this.scenario.preflight ?? [])],
    };
  }

  select(filter: CallFilter = {}): FakeCall[] {
    return this.calls.filter(
      (call) =>
        (filter.capability === undefined || call.capability === filter.capability) &&
        (filter.model === undefined || call.model === filter.model) &&
        (filter.task === undefined || call.llm?.task === filter.task) &&
        (filter.videoKind === undefined || call.video?.kind === filter.videoKind) &&
        (filter.outcome === undefined || call.outcome === filter.outcome),
    );
  }

  count(filter: CallFilter = {}): number {
    return this.select(filter).length;
  }

  /** Sum of what the calls so far have cost. */
  totalCostUsd(): number {
    return this.calls.reduce((sum, call) => sum + call.costUsd, 0);
  }

  /**
   * Makes a take outside the pipeline, for tests that build their own media.
   * The recognizers will know it; it is not recorded as a call.
   */
  speak(text: string, plan: TakePlan = {}): Uint8Array {
    return this.renderTake(text, "test-voice", plan).audio;
  }

  private next(key: string): number {
    const value = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, value);
    return value;
  }

  private record(capability: Capability, model: string, estimateUsd: number): FakeCall {
    const call: FakeCall = {
      seq: this.calls.length + 1,
      capability,
      model,
      outcome: "ok",
      estimateUsd,
      costUsd: 0,
    };
    this.calls.push(call);
    return call;
  }

  private failIfPlanned(call: FakeCall, fault: Fault | undefined): void {
    if (fault?.crash !== undefined) {
      call.outcome = "crash";
      throw new Error(fault.crash);
    }
    if (fault?.error !== undefined) {
      call.outcome = "error";
      const { kind, message, retryAfterSec } = fault.error;
      throw new ProviderError(
        kind,
        message ?? `fake ${kind} error from ${call.model}`,
        retryAfterSec === undefined ? {} : { retryAfterSec },
      );
    }
  }

  private async generateObject(request: LlmRequest): Promise<LlmResponse> {
    const n = this.next(`llm:${request.task}`);
    const call = this.record("llm", request.model, FAKE_PRICES.llm);
    const keys = schemaKeys(request.schema);
    call.llm = {
      task: request.task,
      prompt: request.prompt,
      system: request.system,
      schemaKeys: keys,
      mediaCount: request.media?.length ?? 0,
    };
    this.failIfPlanned(call, pick(this.scenario.llmFaults?.[request.task], n));

    let object: Record<string, unknown>;
    switch (request.task) {
      case "script": {
        object = {
          logline: "A lighthouse keeper sends a late sailor a warning.",
          character: {
            description: "A woman in her sixties with silver hair and a navy raincoat",
            voiceKind: "female",
          },
          setting: "The gallery of a stone lighthouse at dusk, dark sea below",
          style: "Cinematic, warm practical light, shallow depth of field",
          establishing: {
            action: "Waves roll under the lighthouse as its lamp comes on",
            camera: "Slow push-in on a wide view",
          },
          dialogue: {
            action: "She looks into the camera and speaks",
            camera: "Static medium close-up",
            emotion: "Calm urgency",
          },
        };
        if (keys.includes("line")) {
          object.line = this.scenario.generatedLines?.[n - 1] ?? DEFAULT_GENERATED_LINE;
        }
        object = { ...object, ...pick(this.scenario.script, n) };
        break;
      }
      case "pronunciation_judge":
        object = { ...GOOD_PRONUNCIATION, ...pick(this.scenario.pronunciationJudge, n) };
        break;
      case "establishing_keyframe_judge":
        object = {
          ...GOOD_ESTABLISHING_KEYFRAME,
          ...pick(this.scenario.establishingKeyframeJudge, n),
        };
        break;
      case "dialogue_keyframe_judge":
        object = { ...GOOD_DIALOGUE_KEYFRAME, ...pick(this.scenario.dialogueKeyframeJudge, n) };
        break;
      case "lip_judge":
        object = { ...GOOD_LIP, ...pick(this.scenario.lipJudge, n) };
        break;
    }

    call.llm.object = object;
    call.costUsd = FAKE_PRICES.llm;
    return { object, costUsd: FAKE_PRICES.llm };
  }

  private renderTake(
    text: string,
    voice: string,
    plan: TakePlan,
  ): { take: number; audio: Uint8Array } {
    const take = this.next("take");
    const speechSec = Math.max(0.6, countWords(text) * (plan.secPerWord ?? 0.32));
    const cutOff = plan.cutOff === true;
    const audio = synthesizeTake({
      take,
      speechSec,
      leadSilenceSec: plan.leadSilenceSec ?? 0.05,
      tailSilenceSec: cutOff ? 0 : (plan.tailSilenceSec ?? 0.03),
      cutOff,
    });
    this.takes.set(take, { text, voice });
    return { take, audio };
  }

  private async synthesize(request: TtsRequest): Promise<TtsResponse> {
    const n = this.next("tts");
    const call = this.record("tts", request.model, FAKE_PRICES.tts);
    const plan = pick(this.scenario.takes, n) ?? {};
    call.tts = {
      take: 0,
      text: request.text,
      voice: request.voice,
      attempt: request.attempt,
      remoteUrl: "",
    };
    this.failIfPlanned(call, plan);

    const { take, audio } = this.renderTake(request.text, request.voice, plan);
    const remoteUrl = `https://fake.invalid/speech/take-${take}.wav`;
    const expiresAtMs = this.now().getTime() + SPEECH_LINK_LIFETIME_MS;
    this.speechLinks.set(remoteUrl, {
      sha256: createHash("sha256").update(audio).digest("hex"),
      expiresAtMs,
    });
    call.tts.take = take;
    call.tts.remoteUrl = remoteUrl;
    call.costUsd = FAKE_PRICES.tts;
    return {
      audio,
      format: "wav",
      costUsd: FAKE_PRICES.tts,
      remoteUrl,
      remoteUrlExpiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  private mishear(model: string, take: number, spoken: string, underSound: boolean): string {
    const rules = this.scenario.mishear ?? [];
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      const left = this.mishearLeft[i] ?? 0;
      if (rule && rule.model === model && rule.take === take && left > 0) {
        if (rule.underSound === true && !underSound) continue;
        this.mishearLeft[i] = left - 1;
        return rule.text;
      }
    }
    return spoken;
  }

  /** Recognizers format text differently, as real ones do. */
  private style(model: string, text: string): string {
    if (model !== this.models.recognizers[1]) return text;
    const plain = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s'’-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    return `${plain}.`;
  }

  /**
   * What a recognizer writes for sound that is not speech. Real ones differ:
   * one tags it, one writes a stage direction, one writes nothing.
   */
  private soundNote(model: string, alone: boolean): string {
    const rule = (this.scenario.soundHeardAs ?? []).find((entry) => entry.model === model);
    if (rule && alone) return rule.text;
    if (model === this.models.recognizers[0]) return "[noise]";
    if (model === this.models.recognizers[1]) return "*sigh*";
    return "";
  }

  private async transcribe(request: SttRequest): Promise<SttResponse> {
    this.next(`stt:${request.model}`);
    const call = this.record("stt", request.model, FAKE_PRICES.stt);
    const bytes = await readFile(request.audioPath);
    const analysis = await analyzeAudio(request.audioPath, this.ffmpegPath);

    const heard: { startSec: number; endSec: number; text: string }[] = [];
    const takesHeard: number[] = [];
    const alone = !analysis.segments.some((segment) => segment.take !== null);
    for (const segment of analysis.segments) {
      let text = this.soundNote(request.model, alone);
      if (segment.take !== null) {
        const spoken = this.takes.get(segment.take);
        if (spoken) {
          takesHeard.push(segment.take);
          const underSound = analysis.background.length > 0;
          text = this.style(
            request.model,
            this.mishear(request.model, segment.take, spoken.text, underSound),
          );
        }
      }
      heard.push({ startSec: segment.startSec, endSec: segment.endSec, text });
    }
    for (const stretch of analysis.background) {
      // One note where the sound starts, as real recognizers place it.
      heard.push({
        startSec: stretch.startSec,
        endSec: Math.min(stretch.endSec, stretch.startSec + 0.3),
        text: this.soundNote(request.model, alone),
      });
    }
    heard.sort((a, b) => a.startSec - b.startSec);

    const parts: string[] = [];
    const words: Word[] = [];
    for (const item of heard) {
      if (item.text === "") continue;
      const tokens = item.text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token));
      const step = (item.endSec - item.startSec) / Math.max(1, tokens.length);
      tokens.forEach((token, index) => {
        words.push({
          text: token,
          startSec: round3(item.startSec + index * step),
          endSec: round3(item.startSec + (index + 1) * step),
        });
      });
      parts.push(item.text);
    }

    const text = parts.join(" ");
    call.stt = {
      audioPath: request.audioPath,
      audioSha256: createHash("sha256").update(bytes).digest("hex"),
      takesHeard,
      text,
    };
    call.costUsd = FAKE_PRICES.stt;
    return { text, words, costUsd: FAKE_PRICES.stt };
  }

  private async generateImage(request: ImageRequest): Promise<ImageResponse> {
    const n = this.next("image");
    const call = this.record("image", request.model, FAKE_PRICES.image);
    const plan = pick(this.scenario.images, n) ?? {};
    const width = plan.width ?? 768;
    const height = plan.height ?? 1376;
    call.image = { prompt: request.prompt, attempt: request.attempt, width, height };
    this.failIfPlanned(call, plan);

    const colour = IMAGE_COLOURS[n % IMAGE_COLOURS.length] ?? [128, 128, 128];
    call.costUsd = FAKE_PRICES.image;
    // No cost is reported, so the pipeline has to fall back to its estimate.
    return { image: encodePng(width, height, colour), format: "png", costUsd: null };
  }

  private videoPrice(request: VideoRequest): number {
    const perSec =
      request.kind === "audio_driven"
        ? FAKE_PRICES.audioDrivenPerSec
        : FAKE_PRICES.imageToVideoPerSec;
    return round3(perSec * request.durationSec);
  }

  private async mediaDuration(path: string): Promise<number> {
    const result = await runOrThrow(this.ffprobePath, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      path,
    ]);
    return Number(result.stdout.toString("utf8").trim());
  }

  /**
   * The talking model fetches the audio itself, so it has rules about the
   * link: HTTPS only, one the speech model handed out, not run out. The fake
   * adds one of its own: the file the pipeline holds must be what the link
   * serves, or the pipeline is about to lip-sync to different audio from the
   * audio it checked.
   */
  private async refuseBadAudioLink(
    call: FakeCall,
    request: Extract<VideoRequest, { kind: "audio_driven" }>,
    audioSha256: string,
  ): Promise<void> {
    const refuse = (message: string): never => {
      call.outcome = "error";
      throw new ProviderError("rejected", message, { status: 400 });
    };
    if (!request.audioUrl.startsWith("https://")) {
      refuse("Invalid reference URL: audio_url.url: Only HTTPS URLs are allowed");
    }
    const link = this.speechLinks.get(request.audioUrl);
    if (link === undefined) return refuse("the audio could not be fetched from the address given");
    if (this.now().getTime() >= link.expiresAtMs) refuse("the link to the audio has run out");
    if (link.sha256 !== audioSha256) {
      refuse("the address given does not serve the audio file the request names");
    }
  }

  private async generateVideo(request: VideoRequest): Promise<VideoResponse> {
    const n = this.next(`video:${request.model}`);
    const price = this.videoPrice(request);
    const call = this.record("video", request.model, price);
    const plan = pick(this.scenario.clips?.[request.model], n) ?? {};
    const talking = request.kind === "audio_driven";
    const audioSha256 = talking
      ? createHash("sha256")
          .update(await readFile(request.audioPath))
          .digest("hex")
      : undefined;
    call.video = {
      kind: request.kind,
      attempt: request.attempt,
      durationSec: request.durationSec,
      quality: request.quality,
      imagePath: request.imagePath,
      audioPath: talking ? request.audioPath : undefined,
      audioUrl: talking ? request.audioUrl : undefined,
      audioSha256,
      sound: talking ? undefined : request.sound,
    };
    this.failIfPlanned(call, plan);
    if (talking) await this.refuseBadAudioLink(call, request, audioSha256 ?? "");

    // Sizes, frame rates and stream layout as the real models return them.
    const portrait = talking ? "360x640" : "400x736";
    const size = plan.landscape === true ? "640x360" : portrait;
    const rate = talking ? 25 : 24;
    const look = plan.look ?? "moving";
    const source =
      look === "moving"
        ? `testsrc2=size=${size}:rate=${rate}`
        : `color=c=${look === "black" ? "black" : "0x3a6ea5"}:size=${size}:rate=${rate}`;

    const dir = await mkdtemp(join(tmpdir(), "itv-fake-video-"));
    try {
      let out = join(dir, "clip.mp4");
      const args = ["-v", "error", "-y", "-f", "lavfi", "-i", source];
      let expectedSec: number;
      if (talking) {
        // A talking model returns a clip about as long as the audio it was
        // given, minus the quiet end, with the audio stream before the video.
        expectedSec = (await this.mediaDuration(request.audioPath)) - TALKING_TRIM_SEC;
        args.push("-i", request.audioPath, "-map", "1:a:0", "-map", "0:v:0");
        args.push("-c:a", "aac", "-b:a", "128k", "-ar", "48000");
      } else {
        expectedSec = request.durationSec;
        const sound = request.sound ? (plan.sound ?? "scene") : "none";
        if (sound === "none") {
          args.push("-an");
        } else {
          // A low, even bed with one louder event at 60% of the clip: where
          // the steadiest stretch is not is then a fact the tests can use.
          const eventAt = (SCENE_EVENT_AT * expectedSec).toFixed(3);
          const eventEnd = (SCENE_EVENT_AT * expectedSec + SCENE_EVENT_SEC).toFixed(3);
          const bed =
            "anoisesrc=color=white:seed=11:sample_rate=48000:amplitude=0.9," +
            "highpass=f=60,highpass=f=60,lowpass=f=110,lowpass=f=110," +
            `volume=${SCENE_BED_GAIN},` +
            `volume=enable='between(t,${eventAt},${eventEnd})':volume=${SCENE_EVENT_GAIN}`;
          args.push("-f", "lavfi", "-i", bed);
          if (sound === "speech") {
            // Somebody talks in the scene: a take of its own, half a second in.
            const voice = join(dir, "voice.wav");
            await writeFile(voice, this.speak("there is somebody talking back there"));
            args.push("-i", voice, "-filter_complex");
            args.push("[2:a]adelay=500:all=1[v];[1:a][v]amix=inputs=2:normalize=0[a]");
            args.push("-map", "0:v:0", "-map", "[a]");
          } else {
            args.push("-map", "0:v:0", "-map", "1:a:0");
          }
          args.push("-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2");
        }
      }
      const durationSec = Math.max(0.2, expectedSec + (plan.durationDeltaSec ?? 0));
      args.push("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p");
      args.push("-t", durationSec.toFixed(3), "-movflags", "+faststart", out);
      await runOrThrow(this.ffmpegPath, args);

      if (!talking) {
        // The silent model adds a still image as a second video stream.
        const [width, height] = size.split("x").map(Number);
        const thumb = join(dir, "thumb.png");
        await writeFile(thumb, encodePng(width ?? 400, height ?? 736, [58, 110, 165]));
        const withThumb = join(dir, "clip-with-thumbnail.mp4");
        await runOrThrow(this.ffmpegPath, [
          "-v",
          "error",
          "-y",
          "-i",
          out,
          "-i",
          thumb,
          "-map",
          "0:v:0",
          "-map",
          "0:a?",
          "-map",
          "1:v:0",
          "-c:v:0",
          "copy",
          "-c:a",
          "copy",
          "-c:v:1",
          "mjpeg",
          "-disposition:v:1",
          "attached_pic",
          "-movflags",
          "+faststart",
          withThumb,
        ]);
        out = withThumb;
      }

      call.costUsd = price;
      return {
        video: new Uint8Array(await readFile(out)),
        costUsd: price,
        remoteUrl: `https://fake.invalid/video/${call.seq}.mp4`,
        remoteUrlExpiresAt: "2099-01-01T00:00:00.000Z",
      };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

export function createFakeWorld(options: FakeWorldOptions): FakeWorld {
  return new FakeWorld(options);
}
