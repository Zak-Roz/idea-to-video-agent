/**
 * AC-14. `manifest.json` and `events.jsonl` are schema-valid, list every gate,
 * attempt and cost, and contain no secret. SPEC.md, sections 5 and 9.
 *
 * The run has two things go wrong on purpose, so that there are retries to
 * report: the first take is cut short, and the first video request is refused
 * with an error message that quotes the API key.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  EXIT,
  type GateName,
  type Manifest,
  type RunEvent,
  type RunResult,
  STAGE_NAMES,
} from "../../src/contracts/index.js";
import { QUOTED_IDEA } from "../support/ideas.js";
import { TEST_MODELS } from "../support/models.js";
import {
  allGates,
  fileExists,
  listFiles,
  readEvents,
  readManifest,
  sha256,
  startTestRun,
  type TestRun,
  useSandbox,
  verdicts,
} from "../support/run.js";

const sandbox = useSandbox();
const SECRET = "sk-or-v1-0123456789abcdef0123456789abcdef-TESTONLY";
const PRIMARY = TEST_MODELS.dialogueClip.primary;

const EXPECTED_GATES: GateName[] = [
  "preflight.environment",
  "intake.input",
  "script.schema",
  "speech.text_identity",
  "speech.verbatim",
  "speech.truncation",
  "speech.length",
  "speech.pronunciation",
  "keyframe.format",
  "keyframe.judge",
  "clip.format",
  "clip.motion",
  "clip.duration",
  "clip.lip_activity",
  "final.format",
  "final.duration",
  "final.loudness",
  "final.verbatim",
  "final.speech_interval",
  "sound.no_speech",
];

let test: TestRun;
let result: RunResult;
let manifest: Manifest;
let events: RunEvent[];

beforeAll(async () => {
  test = await startTestRun(
    sandbox,
    {
      takes: { calls: [{ cutOff: true }] },
      clips: {
        [PRIMARY]: {
          calls: [
            {
              error: {
                kind: "rejected",
                message: `401 Unauthorized. Request headers: Authorization: Bearer ${SECRET}`,
              },
            },
          ],
        },
      },
    },
    { secrets: [SECRET] },
  );
  result = await test.run({ idea: QUOTED_IDEA });
  manifest = await readManifest(result.runDir);
  events = await readEvents(result.runDir);
});

describe("AC-14 manifest", () => {
  it("is valid, on disk, and the same as what the run returned", () => {
    expect(result.exitCode, result.message).toBe(EXIT.ok);
    expect(manifest).toEqual(result.manifest);
    expect(manifest).toMatchObject({ runId: result.runId, status: "passed", idea: QUOTED_IDEA });
    expect(result.runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/);
  });

  it("lists every stage in order with its attempts", () => {
    expect(manifest.stages.map((stage) => stage.name)).toEqual([...STAGE_NAMES]);
    const attempts = Object.fromEntries(
      manifest.stages.map((stage) => [stage.name, stage.attempts]),
    );
    expect(attempts.speech).toBe(2);
    expect(attempts.shots).toBeGreaterThanOrEqual(2);
    expect(attempts.script).toBe(1);
  });

  it("lists every gate that was checked, including the ones that failed first", () => {
    const names = new Set(allGates(manifest).map((gate) => gate.gate));
    for (const gate of EXPECTED_GATES) {
      expect(names.has(gate), `gate ${gate} is missing from the manifest`).toBe(true);
    }
    expect(verdicts(manifest, "speech.truncation")).toEqual(["fail", "pass"]);
    // The pronunciation check and the scene-sound check are the soft ones.
    // The lint is left out here: on a quoted line it can only warn.
    const soft = new Set<GateName>(["speech.pronunciation", "sound.no_speech"]);
    for (const gate of allGates(manifest)) {
      if (gate.gate === "script.lint") continue;
      expect(gate.hard, gate.gate).toBe(!soft.has(gate.gate));
    }
  });

  it("lists the cost of every paid call", () => {
    const paid = test.world.select({ outcome: "ok" });
    expect(manifest.cost.entries).toHaveLength(paid.length);
    const sum = manifest.cost.entries.reduce((total, entry) => total + entry.usd, 0);
    expect(sum).toBeCloseTo(test.world.totalCostUsd(), 6);
    expect(manifest.cost.totalUsd).toBeCloseTo(sum, 6);

    // The fake image model reports no cost, so those entries are estimates.
    const bySource = (model: string) =>
      new Set(manifest.cost.entries.filter((entry) => entry.model === model).map((e) => e.source));
    expect(bySource(TEST_MODELS.keyframes)).toEqual(new Set(["estimated"]));
    expect(bySource(TEST_MODELS.script)).toEqual(new Set(["reported"]));
    expect(bySource(TEST_MODELS.speech)).toEqual(new Set(["reported"]));
  });

  it("lists media files that exist and match their hashes", async () => {
    expect(manifest.artifacts.length).toBeGreaterThanOrEqual(7);
    for (const artifact of manifest.artifacts) {
      const bytes = await readFile(join(result.runDir, artifact.path));
      expect(bytes.length, artifact.path).toBe(artifact.bytes);
      expect(sha256(bytes), artifact.path).toBe(artifact.sha256);
    }
    const paths = manifest.artifacts.map((artifact) => artifact.path);
    expect(paths).toContain("final.mp4");
    expect(paths.filter((path) => path.startsWith("speech/")).length).toBeGreaterThanOrEqual(2);
    expect(paths.filter((path) => path.startsWith("keyframes/")).length).toBeGreaterThanOrEqual(2);
    expect(paths.filter((path) => path.startsWith("clips/")).length).toBeGreaterThanOrEqual(2);
  });
});

describe("AC-14 run directory", () => {
  it("has the layout of SPEC.md, section 9", async () => {
    for (const name of [
      "input.json",
      "line.json",
      "script.json",
      "timeline.json",
      "final.mp4",
      "qc.json",
      "manifest.json",
      "events.jsonl",
      "checkpoints.sqlite",
    ]) {
      expect(await fileExists(join(result.runDir, name)), name).toBe(true);
    }
  });
});

describe("AC-14 events", () => {
  it("start with the run starting and end with it ending", () => {
    expect(events[0]).toMatchObject({ type: "run_start", runId: result.runId, idea: QUOTED_IDEA });
    expect(events.at(-1)).toMatchObject({ type: "run_end", status: "passed", exitCode: EXIT.ok });
    const times = events.map((event) => Date.parse(event.ts));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("record the start and end of every stage", () => {
    const started = events.flatMap((event) => (event.type === "stage_start" ? [event.stage] : []));
    const ended = events.flatMap((event) => (event.type === "stage_end" ? [event.stage] : []));
    for (const stage of STAGE_NAMES) {
      expect(started, `stage_start for ${stage}`).toContain(stage);
      expect(ended, `stage_end for ${stage}`).toContain(stage);
    }
  });

  it("record every gate result and every cost entry of the manifest", () => {
    const gateEvents = events.flatMap((event) => (event.type === "gate" ? [event.result] : []));
    expect(gateEvents).toHaveLength(allGates(manifest).length);
    const costEvents = events.flatMap((event) => (event.type === "cost" ? [event.entry] : []));
    expect(costEvents).toHaveLength(manifest.cost.entries.length);
    expect(costEvents.reduce((total, entry) => total + entry.usd, 0)).toBeCloseTo(
      manifest.cost.totalUsd,
      6,
    );
  });

  it("record attempts and the provider error", () => {
    const speechAttempts = events.flatMap((event) =>
      event.type === "attempt" && event.stage === "speech" ? [event.attempt] : [],
    );
    expect(speechAttempts).toEqual([1, 2]);
    const errors = events.filter((event) => event.type === "error");
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors.some((event) => event.type === "error" && /401/.test(event.message))).toBe(true);
  });
});

describe("AC-14 secrets", () => {
  it("the API key is in no file of the run and in no message", async () => {
    expect(result.message).not.toContain(SECRET);
    const files = await listFiles(result.runDir);
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const bytes = await readFile(join(result.runDir, file));
      expect(bytes.includes(SECRET), `${file} contains the secret`).toBe(false);
    }
  });
});
