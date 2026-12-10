/**
 * AC-22. What the real providers accept (SPEC.md, section 11). The talking
 * model is given the keyframe and the accepted take as an HTTPS link to the
 * same bytes; a take whose link has run out is not taken from the cache, and
 * no clip is asked for with such a link; clips are asked for by quality, not
 * by a resolution that a model may not offer.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import type { FakeCall, FakeWorld } from "../fakes/world.js";
import { SPEECH_LINK_LIFETIME_MS } from "../fakes/world.js";
import { MISHEARD, QUOTED_IDEA } from "../support/ideas.js";
import { probe } from "../support/media.js";
import { TEST_MODELS } from "../support/models.js";
import { fileExists, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();
const PRIMARY = TEST_MODELS.dialogueClip.primary;
const FALLBACK = TEST_MODELS.dialogueClip.fallback;
const [RECOGNIZER_A, RECOGNIZER_B] = TEST_MODELS.recognizers;
const REFUSED = { error: { kind: "rejected" } } as const;
const HOUR_MS = 60 * 60 * 1000;

function talkingCalls(world: FakeWorld): FakeCall[] {
  return world.select({ capability: "video", videoKind: "audio_driven" });
}

function takes(world: FakeWorld): FakeCall[] {
  return world.select({ capability: "tts" });
}

/** A clock the test moves by hand; the pipeline and the fake world both read it. */
function testClock(start = "2026-12-10T10:00:00.000Z") {
  let current = new Date(start);
  return {
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

describe("AC-22 the talking model's request", () => {
  it("carries the keyframe and the accepted take as a link to the same bytes", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const take = takes(test.world)[0];
    const calls = talkingCalls(test.world);
    expect(calls).toHaveLength(1);
    const request = calls[0]?.video;
    expect(request?.audioUrl).toBe(take?.tts?.remoteUrl);
    expect(request?.audioUrl).toMatch(/^https:\/\//);

    // The local file named in the request is the raw take: the bytes that were
    // transcribed and judged, not a padded or re-encoded copy.
    const raw = result.manifest.artifacts.find((file) => file.model === TEST_MODELS.speech);
    expect(request?.audioSha256).toBe(raw?.sha256);
    const takeSec = (await probe(join(result.runDir, raw?.path ?? ""))).durationSec;
    expect(Math.abs((request?.durationSec ?? 0) - takeSec)).toBeLessThan(0.05);
    expect(await fileExists(request?.imagePath ?? "")).toBe(true);
  });

  it("uses the link of the take that passed, not of one that was rejected", async () => {
    const test = await startTestRun(sandbox, {
      mishear: [
        { model: RECOGNIZER_A, take: 1, text: MISHEARD },
        { model: RECOGNIZER_B, take: 1, text: MISHEARD },
      ],
    });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    const made = takes(test.world);
    expect(made).toHaveLength(2);
    expect(talkingCalls(test.world)[0]?.video?.audioUrl).toBe(made[1]?.tts?.remoteUrl);
  });

  it("asks for draft quality unless the run asks for final", async () => {
    const draft = await startTestRun(sandbox);
    expect((await draft.run({ idea: QUOTED_IDEA })).exitCode).toBe(EXIT.ok);
    const draftCalls = draft.world.select({ capability: "video" });
    expect(draftCalls.length).toBeGreaterThanOrEqual(2);
    expect(draftCalls.every((call) => call.video?.quality === "draft")).toBe(true);

    const final = await startTestRun(sandbox);
    expect((await final.run({ idea: QUOTED_IDEA, quality: "final" })).exitCode).toBe(EXIT.ok);
    const finalCalls = final.world.select({ capability: "video" });
    expect(finalCalls.every((call) => call.video?.quality === "final")).toBe(true);
  });
});

describe("AC-22 a take's link runs out", () => {
  it("replays a cached take while its link works, and makes a new take once it has run out", async () => {
    const clock = testClock();
    const test = await startTestRun(sandbox, {}, { now: clock.now });

    const first = await test.run({ idea: QUOTED_IDEA });
    expect(first.exitCode, first.message).toBe(EXIT.ok);
    const paidCalls = test.world.calls.length;

    clock.advance(HOUR_MS);
    const second = await test.run({ idea: QUOTED_IDEA });
    expect(second.exitCode, second.message).toBe(EXIT.ok);
    expect(test.world.calls.length).toBe(paidCalls);

    // A day later the cached take cannot drive a clip any more. The run does
    // not find that out from a refused request: it makes a new take.
    clock.advance(SPEECH_LINK_LIFETIME_MS);
    const third = await test.run({ idea: QUOTED_IDEA });
    expect(third.exitCode, third.message).toBe(EXIT.ok);
    expect(takes(test.world)).toHaveLength(2);
    expect(test.world.calls.every((call) => call.outcome === "ok")).toBe(true);
    expect(talkingCalls(test.world).at(-1)?.video?.audioUrl).toBe(
      takes(test.world)[1]?.tts?.remoteUrl,
    );
  });

  it("does not ask for a clip with a link that has run out, and says why the run stopped", async () => {
    const clock = testClock();
    const test = await startTestRun(
      sandbox,
      { clips: { [PRIMARY]: { calls: [REFUSED, REFUSED] }, [FALLBACK]: { calls: [REFUSED] } } },
      { now: clock.now },
    );
    const failed = await test.run({ idea: QUOTED_IDEA });
    expect(failed.exitCode).toBe(EXIT.gateFailed);
    expect(talkingCalls(test.world)).toHaveLength(3);

    // Resumed in time, the stage would get new attempts (AC-19). Resumed a day
    // later, the take can no longer be fetched by any model.
    clock.advance(SPEECH_LINK_LIFETIME_MS + HOUR_MS);
    const resumed = await test.run({ resumeRunId: failed.runId });
    expect(resumed.exitCode).toBe(EXIT.gateFailed);
    expect(resumed.manifest.failure?.stage).toBe("shots");
    expect(resumed.message).toMatch(/link|expired|run out/i);
    expect(talkingCalls(test.world)).toHaveLength(3);
    expect(await fileExists(join(resumed.runDir, "final.mp4"))).toBe(false);
  });
});
