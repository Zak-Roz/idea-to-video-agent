/**
 * What the real gateway sends and what it does with the answers, for the
 * requests the live spike of 2026-12-10 showed (SPEC.md, section 11). Driven
 * with a stand-in for the network and copies of the public catalogs.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_MODELS } from "../../src/config/models.js";
import { ProviderError, type VideoRequest } from "../../src/contracts/index.js";
import { pickResolution, videoEstimateFromSkus } from "../../src/providers/openrouter/catalog.js";
import { createOpenRouterGateway } from "../../src/providers/openrouter/gateway.js";
import { chooseVoices, voiceFor } from "../../src/stages/speech.js";
import { fixture, json, standInNetwork } from "./stand-in-network.js";

const SIGNED = "https://openrouter.ai/api/v1/storage/signed/take-abc";
const STORED = "https://storage.example.com/bucket/take-abc.mp3";
const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
const EXPIRES = "2026-12-11T10:00:00.000Z";

let dir = "";
let imagePath = "";
let audioPath = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "itv-gateway-req-"));
  imagePath = join(dir, "keyframe.jpeg");
  audioPath = join(dir, "take-1.mp3");
  await writeFile(imagePath, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
  await writeFile(audioPath, MP3);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function gatewayOn(network: ReturnType<typeof standInNetwork>) {
  return createOpenRouterGateway({
    apiKey: "test-key",
    fetcher: network.fetcher,
    pollIntervalMs: 1,
    sleep: async () => {},
  });
}

const speechAnswer = (
  body: unknown = { url: SIGNED, expires_at: EXPIRES, media_type: "audio/mpeg" },
) => json(200, body, { "x-generation-id": "gen-speech-1" });

const routes = () => ({
  "POST /audio/speech": [speechAnswer()],
  "GET /storage/signed/take-abc": [
    new Response(null, { status: 302, headers: { location: STORED } }),
  ],
  "GET /bucket/take-abc.mp3": [new Response(MP3, { headers: { "content-type": "audio/mpeg" } })],
  "GET /generation": [json(200, { data: { id: "gen-speech-1", total_cost: 0.0041 } })],
});

describe("speech", () => {
  it("asks for mp3 delivered as a link, and nothing else changes the line", async () => {
    const network = standInNetwork(routes());
    const text = "Keep the lamp lit, Tom; the 'Mary Ellen' is still out there.";
    await gatewayOn(network).tts.synthesize({
      model: "elevenlabs/eleven-v3",
      voice: "sarah",
      text,
      attempt: 1,
    });

    expect(network.bodies("POST /audio/speech")).toEqual([
      {
        model: "elevenlabs/eleven-v3",
        input: text,
        voice: "sarah",
        response_format: "mp3",
        output_delivery: "url",
      },
    ]);
    const sent = network.seen.find((r) => r.route === "POST /audio/speech");
    expect(sent?.headers.get("authorization")).toBe("Bearer test-key");
  });

  it("downloads the take from the link, keeps the address the redirect leads to, and reads the cost", async () => {
    const network = standInNetwork(routes());
    const take = await gatewayOn(network).tts.synthesize({
      model: "elevenlabs/eleven-v3",
      voice: "george",
      text: "Hello there",
      attempt: 1,
    });

    expect(take.audio).toEqual(MP3);
    expect(take.format).toBe("mp3");
    expect(take.remoteUrl).toBe(STORED);
    expect(take.remoteUrlExpiresAt).toBe(EXPIRES);
    expect(take.costUsd).toBe(0.0041);

    // The redirect is followed by hand, so that its target is known.
    const signed = network.seen.find((r) => r.route === "GET /storage/signed/take-abc");
    expect(signed?.redirect).toBe("manual");
    // The key does not go to the storage host.
    const stored = network.seen.find((r) => r.route === "GET /bucket/take-abc.mp3");
    expect(stored?.headers.get("authorization")).toBeNull();
    // The cost is asked for by the generation id of the speech answer.
    const generation = network.seen.find((r) => r.route === "GET /generation");
    expect(new URL(generation?.url ?? "").searchParams.get("id")).toBe("gen-speech-1");
  });

  it("reads a Unix-time expiry as well as an ISO one", async () => {
    const seconds = Date.parse(EXPIRES) / 1000;
    const network = standInNetwork({
      ...routes(),
      "POST /audio/speech": [
        speechAnswer({ url: SIGNED, expires_at: seconds, media_type: "audio/mpeg" }),
      ],
    });
    const take = await gatewayOn(network).tts.synthesize({
      model: "elevenlabs/eleven-v3",
      voice: "sarah",
      text: "Hello",
      attempt: 1,
    });
    expect(take.remoteUrlExpiresAt).toBe(EXPIRES);
  });

  it("keeps the take with an estimated cost when the generation cannot be read", async () => {
    const network = standInNetwork({ ...routes(), "GET /generation": [json(500, {})] });
    const take = await gatewayOn(network).tts.synthesize({
      model: "elevenlabs/eleven-v3",
      voice: "sarah",
      text: "Hello",
      attempt: 1,
    });
    expect(take.costUsd).toBeNull();
    expect(take.remoteUrl).toBe(STORED);
  });

  it("treats an answer without a link as a refused request, not a take", async () => {
    const network = standInNetwork({
      "POST /audio/speech": [new Response(MP3, { headers: { "content-type": "audio/mpeg" } })],
    });
    const failure = await gatewayOn(network)
      .tts.synthesize({ model: "elevenlabs/eleven-v3", voice: "sarah", text: "Hi", attempt: 1 })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).kind).toBe("rejected");
  });
});

describe("a speech request whose answer is lost", () => {
  const ask = (network: ReturnType<typeof standInNetwork>) =>
    gatewayOn(network)
      .tts.synthesize({ model: "elevenlabs/eleven-v3", voice: "sarah", text: "Hi", attempt: 1 })
      .then(
        () => null,
        (error: unknown) => error as ProviderError,
      );
  const refused = () =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
  const dropped = () =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
    });

  it("is a timeout, not retried, when the connection dropped after it was sent", async () => {
    const network = standInNetwork({ "POST /audio/speech": [dropped()] });
    const failure = await ask(network);
    expect(failure?.kind).toBe("timeout");
    expect(network.count("POST /audio/speech")).toBe(1);
  });

  it("is a timeout when the request timed out", async () => {
    const network = standInNetwork({
      "POST /audio/speech": [new DOMException("The operation timed out.", "TimeoutError")],
    });
    expect((await ask(network))?.kind).toBe("timeout");
  });

  it("is a timeout on a 500, 502, 504 or 524, which may come after the take was made", async () => {
    for (const status of [500, 502, 504, 524]) {
      const network = standInNetwork({ "POST /audio/speech": [json(status, {})] });
      expect((await ask(network))?.kind).toBe("timeout");
      expect(network.count("POST /audio/speech")).toBe(1);
    }
  });

  it("stays a transport error when the connection was never made", async () => {
    const network = standInNetwork({ "POST /audio/speech": [refused()] });
    expect((await ask(network))?.kind).toBe("transport");
  });

  it("stays a transport error on a 503 or 429, which the provider answered", async () => {
    const network = standInNetwork({ "POST /audio/speech": [json(503, {})] });
    expect((await ask(network))?.kind).toBe("transport");
  });

  it("is sent with a time limit", async () => {
    const network = standInNetwork(routes());
    let signal: AbortSignal | undefined;
    const fetcher: typeof network.fetcher = (input, init) => {
      if (String(input).endsWith("/audio/speech")) signal = init?.signal ?? undefined;
      return network.fetcher(input, init);
    };
    await gatewayOn({ ...network, fetcher }).tts.synthesize({
      model: "elevenlabs/eleven-v3",
      voice: "sarah",
      text: "Hi",
      attempt: 1,
    });
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

const job = (status: string) => ({ id: "job-1", polling_url: "/videos/job-1", status });
const videoRoutes = () => ({
  "POST /videos": [json(202, job("completed"))],
  "GET /videos/job-1/content": [
    new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
      headers: { "content-type": "video/mp4" },
    }),
  ],
});

function talking(
  model: string,
  quality: VideoRequest["quality"] = "draft",
): Extract<VideoRequest, { kind: "audio_driven" }> {
  return {
    kind: "audio_driven",
    model,
    imagePath,
    aspectRatio: "9:16",
    quality,
    attempt: 1,
    audioPath,
    audioUrl: STORED,
    durationSec: 2.27,
    prompt: "She speaks calmly.",
  };
}

function silent(
  model: string,
  quality: VideoRequest["quality"] = "draft",
  sound = false,
): VideoRequest {
  return {
    kind: "image_to_video",
    model,
    imagePath,
    aspectRatio: "9:16",
    quality,
    attempt: 1,
    prompt: "A harbour at dusk.",
    durationSec: 6,
    sound,
  };
}

async function sentBody(request: VideoRequest): Promise<Record<string, unknown>> {
  const network = standInNetwork(videoRoutes());
  await gatewayOn(network).video.generate(request);
  const [body] = network.bodies("POST /videos");
  return body ?? {};
}

describe("a synchronous paid request whose answer is lost", () => {
  const lost = () =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
    });
  const neverMade = () =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
  const calls = {
    "POST /chat/completions": (gateway: ReturnType<typeof gatewayOn>) =>
      gateway.llm.generateObject({
        model: "google/gemini-2.5-flash",
        task: "script",
        prompt: "Hi",
        schema: z.object({ ok: z.boolean() }),
      }),
    "POST /audio/transcriptions": (gateway: ReturnType<typeof gatewayOn>) =>
      gateway.stt.transcribe({ model: "openai/whisper-1", audioPath }),
    "POST /images": (gateway: ReturnType<typeof gatewayOn>) =>
      gateway.image.generate({
        model: "google/image",
        prompt: "a lamp",
        aspectRatio: "9:16",
        attempt: 1,
      }),
  };
  const failure = (call: () => Promise<unknown>) =>
    call().then(
      () => null,
      (error: unknown) => error as ProviderError,
    );

  for (const [route, call] of Object.entries(calls)) {
    it(`${route}: is a timeout, sent once, when the connection dropped or the gateway timed out`, async () => {
      for (const reply of [lost(), json(504, {}), json(500, {}), json(502, {}), json(524, {})]) {
        const network = standInNetwork({ [route]: [reply] });
        expect((await failure(() => call(gatewayOn(network))))?.kind).toBe("timeout");
        expect(network.count(route)).toBe(1);
      }
    });

    it(`${route}: stays a transport error when it never reached the provider or was declined`, async () => {
      for (const reply of [neverMade(), json(503, {}), json(429, {}), json(408, {})]) {
        const network = standInNetwork({ [route]: [reply] });
        expect((await failure(() => call(gatewayOn(network))))?.kind).toBe("transport");
      }
    });
  }
});

describe("the talking-clip request", () => {
  it("gives heygen/avatar-iv the keyframe and the take's link as references, with its aspect ratio", async () => {
    const body = await sentBody(talking("heygen/avatar-iv"));
    expect(body).toEqual({
      model: "heygen/avatar-iv",
      aspect_ratio: "9:16",
      resolution: "720p",
      prompt: "She speaks calmly.",
      input_references: [
        {
          type: "image_url",
          image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
        },
        { type: "audio_url", audio_url: { url: STORED } },
      ],
    });
  });

  it("gives the fallback no aspect ratio, which its catalog entry does not list", async () => {
    const body = await sentBody(talking("heygen/heygen-avatar-6-turbo"));
    expect(body).toEqual({
      model: "heygen/heygen-avatar-6-turbo",
      resolution: "1080p",
      prompt: "She speaks calmly.",
      input_references: [
        {
          type: "image_url",
          image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
        },
        { type: "audio_url", audio_url: { url: STORED } },
      ],
    });
  });

  it("refuses to send a link that is not HTTPS", async () => {
    const network = standInNetwork(videoRoutes());
    const failure = await gatewayOn(network)
      .video.generate({ ...talking("heygen/avatar-iv"), audioUrl: "data:audio/mpeg;base64,AAAA" })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect((failure as ProviderError).kind).toBe("rejected");
    expect(network.count("POST /videos")).toBe(0);
  });
});

describe("the establishing-clip request", () => {
  it("asks for the scene's sound when the request has sound (v0.7)", async () => {
    for (const model of ["x-ai/grok-imagine-video-1.5-lite", "alibaba/wan-3.0"]) {
      expect((await sentBody(silent(model, "draft", true))).generate_audio).toBe(true);
      expect((await sentBody(silent(model, "draft", false))).generate_audio).toBe(false);
    }
  });

  it("gives the keyframe as the first frame, whole seconds and no audio under --no-sound", async () => {
    const body = await sentBody(silent("x-ai/grok-imagine-video-1.5-lite"));
    expect(body).toEqual({
      model: "x-ai/grok-imagine-video-1.5-lite",
      aspect_ratio: "9:16",
      resolution: "480p",
      prompt: "A harbour at dusk.",
      duration: 6,
      generate_audio: false,
      frame_images: [
        {
          type: "image_url",
          image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) },
          frame_type: "first_frame",
        },
      ],
    });
  });
});

describe("resolution by quality, from each model's catalog entry", () => {
  const cases = [
    ["heygen/avatar-iv", talking, "720p", "720p"],
    ["heygen/heygen-avatar-6-turbo", talking, "1080p", "1080p"],
    ["x-ai/grok-imagine-video-1.5-lite", silent, "480p", "720p"],
    ["alibaba/wan-3.0", silent, "480p", "720p"],
  ] as const;

  for (const [model, make, draft, final] of cases) {
    it(`${model}: ${draft} for draft, ${final} for final`, async () => {
      expect((await sentBody(make(model, "draft"))).resolution).toBe(draft);
      expect((await sentBody(make(model, "final"))).resolution).toBe(final);
    });
  }

  it("takes 720p, or the lowest above it, for final", () => {
    expect(pickResolution(["480p", "1080p", "720p"], "final")).toBe("720p");
    expect(pickResolution(["1080p", "2K"], "final")).toBe("1080p");
    expect(pickResolution(["360p", "480p"], "final")).toBe("480p");
    expect(pickResolution(null, "draft")).toBeUndefined();
  });
});

describe("estimates from the catalogs' price lists", () => {
  const skus = (id: string) => {
    const catalog = fixture("videos-models.json") as {
      data: { id: string; pricing_skus: Record<string, string> }[];
    };
    return catalog.data.find((m) => m.id === id)?.pricing_skus ?? null;
  };

  it("reads each model's own key names", () => {
    // cents per second at 480p, plus cents per input image.
    expect(
      videoEstimateFromSkus(skus("x-ai/grok-imagine-video-1.5-lite"), "480p", 3, 1),
    ).toBeCloseTo(0.07);
    expect(videoEstimateFromSkus(skus("alibaba/wan-3.0"), "480p", 3, 1)).toBeCloseTo(0.15);
    expect(videoEstimateFromSkus(skus("heygen/avatar-iv"), "720p", 4, 1)).toBeCloseTo(0.2);
    expect(videoEstimateFromSkus(skus("heygen/heygen-avatar-6-turbo"), "1080p", 4, 1)).toBeCloseTo(
      0.2,
    );
    expect(videoEstimateFromSkus(null, "480p", 4, 1)).toBeNull();
  });

  it("uses the price list once the catalog is read, and SPEC section 11 before", async () => {
    const network = standInNetwork(videoRoutes());
    const gateway = gatewayOn(network);
    const request = silent("alibaba/wan-3.0");
    expect(gateway.video.estimateCostUsd(request)).toBeCloseTo(0.05 * 6 + 0.01);
    await gateway.video.generate(request);
    expect(gateway.video.estimateCostUsd(request)).toBeCloseTo(0.05 * 6);
  });
});

describe("preflight", () => {
  it("passes the configured models and voices", async () => {
    const network = standInNetwork({});
    expect(await gatewayOn(network).preflight(DEFAULT_MODELS)).toEqual([]);
  });

  it("names a voice the speech model's catalog entry does not list", async () => {
    const network = standInNetwork({});
    const problems = await gatewayOn(network).preflight({
      ...DEFAULT_MODELS,
      voices: { female: ["sarah", "jessica"], male: ["george", "Rachel"] },
    });
    expect(problems).toEqual([{ kind: "unknown_voice", detail: "Rachel" }]);
  });
});

describe("speech voices", () => {
  it("gives every set of three attempts two in the first voice and one in the other", () => {
    const voices = [1, 2, 3, 4, 5, 6].map((attempt) => voiceFor(attempt, "sarah", "george"));
    expect(voices).toEqual(["sarah", "sarah", "george", "sarah", "sarah", "george"]);
  });

  it("takes both voices of the kind the script asked for, never the other kind", () => {
    const script = (voiceKind: "female" | "male") =>
      ({ character: { description: "x", voiceKind, voice: "ignored" } }) as Parameters<
        typeof chooseVoices
      >[0];
    expect(chooseVoices(script("male"), DEFAULT_MODELS.voices)).toEqual(["george", "brian"]);
    expect(chooseVoices(script("female"), DEFAULT_MODELS.voices)).toEqual(["sarah", "jessica"]);
  });
});
