/**
 * AC-07. The establishing duration is planned so the total is within 8 to 30 s,
 * and a take that cannot fit ends with exit 2.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, LIMITS, TimelineSchema } from "../../src/contracts/index.js";
import type { FakeWorld } from "../fakes/world.js";
import { ideaWithLine, lineOfWords } from "../support/ideas.js";
import { probe } from "../support/media.js";
import { fileExists, readRunFile, startTestRun, useSandbox, verdicts } from "../support/run.js";

const sandbox = useSandbox();

function establishingRequests(world: FakeWorld): number[] {
  return world
    .select({ capability: "video", videoKind: "image_to_video" })
    .map((call) => call.video?.durationSec ?? 0);
}

describe("AC-07 duration planning", () => {
  it("stretches the establishing shot so that a very short line still gives 8 seconds", async () => {
    const test = await startTestRun(sandbox);
    const result = await test.run({ idea: ideaWithLine("Come back") });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    for (const requested of establishingRequests(test.world)) {
      expect(requested).toBeGreaterThanOrEqual(LIMITS.establishingMinSec);
      expect(requested).toBeLessThanOrEqual(LIMITS.establishingMaxSec);
    }
    const info = await probe(join(result.runDir, "final.mp4"));
    expect(info.durationSec).toBeGreaterThanOrEqual(LIMITS.finalMinSec);
    expect(info.durationSec).toBeLessThanOrEqual(LIMITS.finalMaxSec);

    const timeline = await readRunFile(result.runDir, "timeline.json", TimelineSchema);
    const planned = timeline.clips.reduce((sum, clip) => sum + clip.durationSec, 0);
    expect(planned).toBeGreaterThanOrEqual(LIMITS.finalMinSec);
    expect(Math.abs(planned - info.durationSec)).toBeLessThan(0.15);
  });

  it("keeps the establishing shot short enough for a long line to fit in 30 seconds", async () => {
    // 45 words at half a second each: a padded take of about 23.7 s.
    const test = await startTestRun(sandbox, { takes: { rest: { secPerWord: 0.5 } } });
    const result = await test.run({ idea: ideaWithLine(lineOfWords(LIMITS.lineMaxWords)) });
    expect(result.exitCode, result.message).toBe(EXIT.ok);

    for (const requested of establishingRequests(test.world)) {
      expect(requested).toBeGreaterThanOrEqual(LIMITS.establishingMinSec);
    }
    const info = await probe(join(result.runDir, "final.mp4"));
    expect(info.durationSec).toBeGreaterThan(26);
    expect(info.durationSec).toBeLessThanOrEqual(LIMITS.finalMaxSec);
    expect(verdicts(result.manifest, "speech.length")).toEqual(["pass"]);
  });

  it("ends the run with exit 2 when the take is too long to ever fit", async () => {
    // 45 words at 0.6 s each: a padded take of about 28 s, over the 26 s limit.
    const test = await startTestRun(sandbox, { takes: { rest: { secPerWord: 0.6 } } });
    const result = await test.run({ idea: ideaWithLine(lineOfWords(LIMITS.lineMaxWords)) });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.manifest.status).toBe("invalid_input");
    expect(result.manifest.failure).toMatchObject({ stage: "speech", gate: "speech.length" });
    expect(verdicts(result.manifest, "speech.length")).toEqual(["fail"]);

    // A new take of the same words would be just as long, so none is made.
    expect(test.world.count({ capability: "tts" })).toBe(1);
    expect(test.world.count({ capability: "image" })).toBe(0);
    expect(test.world.count({ capability: "video" })).toBe(0);
    expect(await fileExists(join(result.runDir, "final.mp4"))).toBe(false);
  });
});
