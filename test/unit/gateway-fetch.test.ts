/**
 * A paid request is sent once (SPEC.md, section 8). The gateway is driven
 * with a stand-in for the network: no request leaves the process.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ATTEMPTS, ProviderError, type VideoRequest } from "../../src/contracts/index.js";
import { createOpenRouterGateway } from "../../src/providers/openrouter/gateway.js";

type Reply = Response | Error;

/** Answers requests by "METHOD path"; each route plays its replies in order, then repeats the last. */
function standInNetwork(routes: Record<string, Reply[]>) {
  const seen: string[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const route = `${request.method} ${new URL(request.url).pathname.replace(/^\/api\/v1/, "")}`;
    const count = seen.filter((r) => r === route).length;
    seen.push(route);
    const replies = routes[route];
    const reply = replies?.[Math.min(count, replies.length - 1)];
    if (reply === undefined) return new Response("not found", { status: 404 });
    if (reply instanceof Error) throw reply;
    return reply.clone();
  };
  return { fetcher, count: (route: string) => seen.filter((r) => r === route).length };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const job = (status: string) => ({ id: "job-1", polling_url: "/videos/job-1", status });
const mp4 = () =>
  new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
    status: 200,
    headers: { "content-type": "video/mp4" },
  });
const unavailable = () => json(503, { error: { code: 503, message: "unavailable" } });

let dir = "";
let request: VideoRequest;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "itv-gateway-"));
  const imagePath = join(dir, "frame.png");
  await writeFile(imagePath, new Uint8Array([137, 80, 78, 71]));
  request = {
    kind: "image_to_video",
    model: "test/video-model",
    imagePath,
    aspectRatio: "9:16",
    resolution: "480p",
    prompt: "a harbour at dusk",
    durationSec: 4,
    attempt: 1,
  };
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function gatewayOn(network: ReturnType<typeof standInNetwork>, sleeps: number[] = []) {
  return createOpenRouterGateway({
    apiKey: "test-key",
    fetcher: network.fetcher,
    pollIntervalMs: 1,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
}

describe("video generation sends its paid request once", () => {
  it("retries one failed poll and one failed download against the same job", async () => {
    const network = standInNetwork({
      "POST /videos": [json(202, job("pending"))],
      "GET /videos/job-1": [new TypeError("fetch failed"), json(200, job("completed"))],
      "GET /videos/job-1/content": [unavailable(), mp4()],
    });
    const sleeps: number[] = [];
    const response = await gatewayOn(network, sleeps).video.generate(request);

    expect(response.video.byteLength).toBe(8);
    expect(network.count("POST /videos")).toBe(1);
    expect(network.count("GET /videos/job-1")).toBe(2);
    expect(network.count("GET /videos/job-1/content")).toBe(2);
    // One poll interval, then a backoff for the poll and one for the download.
    expect(sleeps.filter((ms) => ms >= 1000)).toHaveLength(2);
  });

  it("gives up with a timeout, not a transport error, when the result cannot be fetched", async () => {
    const network = standInNetwork({
      "POST /videos": [json(202, job("completed"))],
      "GET /videos/job-1/content": [unavailable()],
    });
    const failure = await gatewayOn(network)
      .video.generate(request)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect(failure).toBeInstanceOf(ProviderError);
    expect((failure as ProviderError).kind).toBe("timeout");
    expect(network.count("POST /videos")).toBe(1);
    expect(network.count("GET /videos/job-1/content")).toBe(ATTEMPTS.transportRetries + 1);
  });

  it("downloads an image link again instead of generating the image again", async () => {
    const network = standInNetwork({
      "POST /images": [
        json(200, { created: 1, data: [{ url: "https://cdn.invalid/result.png" }] }),
      ],
      "GET /result.png": [new TypeError("fetch failed"), new Response(new Uint8Array([1, 2, 3]))],
    });
    const response = await gatewayOn(network).image.generate({
      model: "test/image-model",
      prompt: "a lighthouse keeper",
      aspectRatio: "9:16",
      attempt: 1,
    });

    expect(response.image.byteLength).toBe(3);
    expect(network.count("POST /images")).toBe(1);
    expect(network.count("GET /result.png")).toBe(2);
  });

  it("reports a failed submission as a transport error, for the pipeline to retry", async () => {
    const network = standInNetwork({ "POST /videos": [unavailable()] });
    const failure = await gatewayOn(network)
      .video.generate(request)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect((failure as ProviderError).kind).toBe("transport");
    expect(network.count("POST /videos")).toBe(1);
  });

  it("does not submit again when the submission may have reached the provider", async () => {
    const dropped = new TypeError("fetch failed", {
      cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
    });
    const network = standInNetwork({ "POST /videos": [dropped, json(202, job("completed"))] });
    const failure = await gatewayOn(network)
      .video.generate(request)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect((failure as ProviderError).kind).toBe("timeout");
    expect(network.count("POST /videos")).toBe(1);
  });

  it("treats a gateway timeout on submission as a possible job, not a transport error", async () => {
    const network = standInNetwork({
      "POST /videos": [json(504, { error: { code: 504, message: "gateway timeout" } })],
    });
    const failure = await gatewayOn(network)
      .video.generate(request)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect((failure as ProviderError).kind).toBe("timeout");
  });

  it("keeps a connection that was never made a transport error", async () => {
    const refused = new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
    const network = standInNetwork({ "POST /videos": [refused] });
    const failure = await gatewayOn(network)
      .video.generate(request)
      .then(
        () => null,
        (error: unknown) => error,
      );

    expect((failure as ProviderError).kind).toBe("transport");
  });
});
