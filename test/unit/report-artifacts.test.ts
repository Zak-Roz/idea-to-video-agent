import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelConfig, ProviderGateway } from "../../src/contracts/index.js";
import { sha256 } from "../../src/core/hash.js";
import { RunContext } from "../../src/core/run-context.js";
import { reportStage } from "../../src/stages/report.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function context(): Promise<RunContext> {
  const runDir = await mkdtemp(join(tmpdir(), "report-artifacts-"));
  dirs.push(runDir);
  const models: ModelConfig = {
    script: "m/script",
    judge: "m/judge",
    speech: "m/speech",
    voices: { female: ["a", "b"], male: ["c", "d"] },
    recognizers: ["m/stt-a", "m/stt-b"],
    recognizerTieBreak: "m/stt-c",
    keyframes: "m/image",
    dialogueClip: { primary: "m/talk", fallback: "m/talk2" },
    establishingClip: { primary: "m/i2v", fallback: "m/i2v2" },
  };
  return new RunContext({
    runId: "20261209-000000-abcdef",
    runDir,
    cacheDir: join(runDir, ".cache"),
    gateway: {} as ProviderGateway,
    models,
    tools: { ffmpeg: "ffmpeg", ffprobe: "ffprobe" },
    options: { quality: "draft", maxCostUsd: 1, fresh: false, sceneSound: true, rounds: 1 },
    secrets: [],
    sleep: async () => {},
    now: () => new Date(),
  });
}

describe("report artifacts", () => {
  it("lists media written by a stage that failed before returning", async () => {
    const ctx = await context();
    // A stage writes two files and then throws: nothing reaches the graph state.
    await ctx.media("keyframes/dialogue-1.png", "m/image", new Uint8Array([1, 2, 3]));
    await ctx.media("keyframes/dialogue-2.png", "m/image", new Uint8Array([4, 5]));
    const manifest = await reportStage(ctx, {
      idea: "an idea",
      line: null,
      artifacts: [],
      outcome: {
        status: "failed",
        exitCode: 1,
        stage: "keyframes",
        gate: null,
        message: "failed",
      },
    });
    expect(manifest.artifacts.map((a) => a.path)).toEqual([
      "keyframes/dialogue-1.png",
      "keyframes/dialogue-2.png",
    ]);
    for (const artifact of manifest.artifacts) {
      const bytes = await readFile(ctx.abs(artifact.path));
      expect(artifact.sha256).toBe(sha256(bytes));
      expect(artifact.bytes).toBe(bytes.byteLength);
      expect(artifact.model).toBe("m/image");
    }
  });

  it("describes a rewritten file as it is on disk", async () => {
    const ctx = await context();
    await ctx.media("final.mp4", "ffmpeg", new Uint8Array([1]));
    await writeFile(ctx.abs("final.mp4"), new Uint8Array([9, 9, 9, 9]));
    const manifest = await reportStage(ctx, {
      idea: "an idea",
      line: null,
      artifacts: [],
      outcome: null,
    });
    expect(manifest.artifacts).toHaveLength(1);
    expect(manifest.artifacts[0]?.bytes).toBe(4);
  });
});
