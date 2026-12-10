/**
 * AC-15. Preflight exits 2 for a missing key, a missing ffmpeg, an unknown
 * model slug and an unknown voice, before any paid call. SPEC.md, section 11.
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/contracts/index.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { REPO_ROOT } from "../support/implementation.js";
import { run } from "../support/media.js";
import { gatesNamed, startTestRun, useSandbox } from "../support/run.js";

const sandbox = useSandbox();

describe("AC-15 preflight", () => {
  it("exits 2 when ffmpeg is missing", async () => {
    const test = await startTestRun(sandbox, {}, { ffmpegPath: "/nonexistent/bin/ffmpeg" });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toMatch(/ffmpeg/i);
    expect(result.manifest.status).toBe("invalid_input");
    expect(gatesNamed(result.manifest, "preflight.environment").map((g) => g.verdict)).toEqual([
      "fail",
    ]);
    expect(test.world.calls).toEqual([]);
  });

  it("exits 2 when ffmpeg is older than version 6", async () => {
    const bin = join(sandbox.root, "old-ffmpeg");
    await mkdir(bin, { recursive: true });
    const oldFfmpeg = join(bin, "ffmpeg");
    await writeFile(
      oldFfmpeg,
      '#!/bin/sh\necho "ffmpeg version 4.4.2 Copyright (c) 2000-2021 the FFmpeg developers"\n',
    );
    await chmod(oldFfmpeg, 0o755);

    const test = await startTestRun(sandbox, {}, { ffmpegPath: oldFfmpeg });
    const result = await test.run({ idea: QUOTED_IDEA });
    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toMatch(/ffmpeg/i);
    expect(result.message).toContain("6");
    expect(test.world.calls).toEqual([]);
  });

  it("exits 2 and names the slug when a configured model does not exist", async () => {
    const test = await startTestRun(sandbox, {
      preflight: [{ kind: "unknown_model", detail: "heygen/avatar-iv" }],
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toContain("heygen/avatar-iv");
    expect(result.manifest.failure).toMatchObject({
      gate: "preflight.environment",
      resumeCommand: null,
    });
    expect(test.world.calls).toEqual([]);
  });

  it("exits 2 and names the voice when the speech model does not offer it", async () => {
    const test = await startTestRun(sandbox, {
      preflight: [{ kind: "unknown_voice", detail: "Rachel" }],
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toContain("Rachel");
    expect(result.message).toMatch(/voice/i);
    expect(result.manifest.failure).toMatchObject({
      gate: "preflight.environment",
      resumeCommand: null,
    });
    expect(test.world.calls).toEqual([]);
  });

  it("exits 2 and names the variable when the gateway has no key", async () => {
    const test = await startTestRun(sandbox, {
      preflight: [{ kind: "missing_key", detail: "OPENROUTER_API_KEY" }],
    });
    const result = await test.run({ idea: QUOTED_IDEA });

    expect(result.exitCode).toBe(EXIT.invalid);
    expect(result.message).toContain("OPENROUTER_API_KEY");
    expect(test.world.calls).toEqual([]);
  });

  it("the command line exits 2 without a key, and without touching the network", async () => {
    const preload = pathToFileURL(join(REPO_ROOT, "test/support/no-network.mjs")).href;
    const child = await run(
      process.execPath,
      [
        "--import",
        preload,
        "--import",
        "tsx",
        join(REPO_ROOT, "src/cli.ts"),
        "A lighthouse keeper warns a late sailor.",
      ],
      {
        cwd: REPO_ROOT,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          // tsx keeps its cache under the temporary directory. Without this
          // the child falls back to /tmp, which an agent's sandbox cannot write.
          TMPDIR: tmpdir(),
          IDEA_TO_VIDEO_RUNS_DIR: join(sandbox.root, "cli-runs"),
          IDEA_TO_VIDEO_CACHE_DIR: join(sandbox.root, "cli-cache"),
        },
      },
    );

    const output = `${child.stdout.toString("utf8")}\n${child.stderr}`;
    expect(child.code, output).toBe(EXIT.invalid);
    expect(output).toContain("OPENROUTER_API_KEY");
    expect(output).not.toContain("NETWORK ATTEMPT");
  });
});
