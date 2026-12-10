/**
 * Shared set-up for acceptance tests that run the whole pipeline against a
 * fake world, plus readers for the files a run leaves behind.
 */
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import type { z } from "zod";
import {
  type GateName,
  type GateResult,
  type Implementation,
  type Manifest,
  ManifestSchema,
  type PipelineDeps,
  type RunEvent,
  RunEventSchema,
  type RunRequest,
  type RunResult,
} from "../../src/contracts/index.js";
import { createFakeWorld, type FakeWorld, type Scenario } from "../fakes/world.js";
import { loadImplementation } from "./implementation.js";
import { FFMPEG, FFPROBE } from "./media.js";
import { TEST_MODELS } from "./models.js";

export interface Sandbox {
  /** Temporary directory of the current test file. Set before the first test. */
  root: string;
}

/** Call once at the top of a test file. Set ITV_KEEP_TEST_DIRS=1 to inspect the files afterwards. */
export function useSandbox(): Sandbox {
  const sandbox: Sandbox = { root: "" };
  beforeAll(async () => {
    sandbox.root = await mkdtemp(join(tmpdir(), "itv-accept-"));
  });
  afterAll(async () => {
    if (process.env.ITV_KEEP_TEST_DIRS !== "1") {
      await rm(sandbox.root, { recursive: true, force: true });
    }
  });
  return sandbox;
}

export interface TestRun {
  impl: Implementation;
  world: FakeWorld;
  deps: PipelineDeps;
  runsDir: string;
  cacheDir: string;
  /** Every delay the pipeline asked for, in milliseconds. Nothing really waits. */
  sleeps: number[];
  run(request: RunRequest): Promise<RunResult>;
}

let caseNumber = 0;

export async function startTestRun(
  sandbox: Sandbox,
  scenario: Scenario = {},
  overrides: Partial<PipelineDeps> = {},
): Promise<TestRun> {
  const impl = await loadImplementation();
  caseNumber += 1;
  const root = join(sandbox.root, `case-${caseNumber}`);
  const runsDir = join(root, "runs");
  const cacheDir = join(root, "cache");
  await mkdir(runsDir, { recursive: true });
  await mkdir(cacheDir, { recursive: true });

  // The world and the pipeline share one clock, so that links run out for both.
  const world = createFakeWorld({
    models: TEST_MODELS,
    scenario,
    ...(overrides.now === undefined ? {} : { now: overrides.now }),
  });
  const sleeps: number[] = [];
  const deps: PipelineDeps = {
    gateway: world.gateway,
    models: TEST_MODELS,
    runsDir,
    cacheDir,
    ffmpegPath: FFMPEG,
    ffprobePath: FFPROBE,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...overrides,
  };
  return {
    impl,
    world,
    deps,
    runsDir,
    cacheDir,
    sleeps,
    run: (request) => impl.runPipeline(request, deps),
  };
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function readRunFile<T>(
  runDir: string,
  name: string,
  schema: z.ZodType<T>,
): Promise<T> {
  return schema.parse(JSON.parse(await readFile(join(runDir, name), "utf8")));
}

export function readManifest(runDir: string): Promise<Manifest> {
  return readRunFile(runDir, "manifest.json", ManifestSchema);
}

export async function readEvents(runDir: string): Promise<RunEvent[]> {
  const text = await readFile(join(runDir, "events.jsonl"), "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => RunEventSchema.parse(JSON.parse(line)));
}

export function allGates(manifest: Manifest): GateResult[] {
  return manifest.stages.flatMap((stage) => stage.gates);
}

export function gatesNamed(manifest: Manifest, gate: GateName): GateResult[] {
  return allGates(manifest).filter((result) => result.gate === gate);
}

/** Verdicts of one gate in the order they were recorded. */
export function verdicts(manifest: Manifest, gate: GateName): GateResult["verdict"][] {
  return gatesNamed(manifest, gate).map((result) => result.verdict);
}

/** Every file under a directory, as paths relative to it. */
export async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}
