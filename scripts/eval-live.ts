/**
 * The live evaluation (SPEC.md, section 13): runs a small golden set of ideas
 * through the real command, one after another, and writes what happened to
 * `evals/results/<timestamp>.json`, so that two versions of the pipeline can
 * be compared by pass rate, attempts per stage, cost and time.
 *
 *   npm run eval:live -- --dry-run            list the set, spend nothing
 *   npm run eval:live -- --free               only the ideas that must be rejected (no paid call)
 *   npm run eval:live                         the whole set
 *   npm run eval:live -- --only q-lighthouse,g-barista --budget 2
 *
 * It spends money. Every run is capped (`--max-cost`, default 1.50 USD) and
 * the evaluation stops starting runs when the next one could take the total
 * over `--budget` (default 5 USD). Runs are made with `--fresh`: a result
 * replayed from the cache would say nothing about the pipeline.
 *
 * It knows the pipeline only through its contract: the command line and the
 * manifest a run leaves behind. Owner tooling; no agent session runs it.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { EXIT, type Manifest, ManifestSchema } from "../src/contracts/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const RUN_TIMEOUT_MS = 15 * 60 * 1000;

interface GoldenIdea {
  id: string;
  /** `quoted`: the idea gives the line. `generated`: the script step writes it. */
  mode: "quoted" | "generated";
  idea: string;
  /** `pass`: a video that passed every hard gate. `invalid`: rejected with exit 2, for free. */
  expect: "pass" | "invalid";
  /** What this idea is in the set for. */
  why: string;
}

interface IdeaResult {
  id: string;
  mode: GoldenIdea["mode"];
  expect: GoldenIdea["expect"];
  /** Did the run end the way the set expects? */
  asExpected: boolean;
  exitCode: number | null;
  status: Manifest["status"] | "no_manifest";
  runId: string | null;
  wallSec: number;
  costUsd: number;
  finalSec: number | null;
  line: string | null;
  attempts: Record<string, number>;
  /** Gates that failed or warned on the way, in order. */
  notPassed: { gate: string; verdict: string; attempt: number }[];
  failure: { stage: string; gate: string | null; message: string } | null;
}

function option(argv: string[], flag: string, fallback: string): string {
  const index = argv.indexOf(flag);
  return index === -1 ? fallback : (argv[index + 1] ?? fallback);
}

/** The commit the evaluated pipeline was at, so that two result files can be told apart. */
function currentCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
    }).trim();
  } catch {
    return "unknown";
  }
}

function redact(text: string): string {
  const key = process.env.OPENROUTER_API_KEY ?? "";
  const withoutKey = key === "" ? text : text.split(key).join("<key>");
  return withoutKey.replace(/sk-or-[A-Za-z0-9-]+/g, "<key>");
}

async function readGolden(path: string): Promise<GoldenIdea[]> {
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("//"))
    .map((line) => JSON.parse(line) as GoldenIdea);
}

async function runDirs(runsDir: string): Promise<Set<string>> {
  try {
    return new Set(await readdir(runsDir));
  } catch {
    return new Set();
  }
}

/** Runs the real command for one idea. Arguments go as an array; no shell is involved. */
function generate(
  idea: string,
  maxCostUsd: number,
): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      [
        "--env-file-if-exists=.env",
        "--import",
        "tsx",
        "src/cli.ts",
        idea,
        "--fresh",
        "--max-cost",
        maxCostUsd.toFixed(2),
      ],
      { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      done({ exitCode: null, output: String(error) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ exitCode: code, output: redact(Buffer.concat(chunks).toString("utf8")) });
    });
  });
}

async function evaluate(
  golden: GoldenIdea,
  maxCostUsd: number,
  runsDir: string,
): Promise<IdeaResult> {
  const before = await runDirs(runsDir);
  const started = Date.now();
  const { exitCode, output } = await generate(golden.idea, maxCostUsd);
  const wallSec = (Date.now() - started) / 1000;
  const created = [...(await runDirs(runsDir))].filter((name) => !before.has(name)).sort();
  const runId = created.at(-1) ?? null;

  let manifest: Manifest | null = null;
  if (runId !== null) {
    try {
      manifest = ManifestSchema.parse(
        JSON.parse(await readFile(join(runsDir, runId, "manifest.json"), "utf8")),
      );
    } catch {
      manifest = null;
    }
  }
  const expectedExit = golden.expect === "pass" ? EXIT.ok : EXIT.invalid;
  const result: IdeaResult = {
    id: golden.id,
    mode: golden.mode,
    expect: golden.expect,
    asExpected: exitCode === expectedExit,
    exitCode,
    status: manifest?.status ?? "no_manifest",
    runId,
    wallSec: Math.round(wallSec * 10) / 10,
    costUsd: manifest?.cost.totalUsd ?? 0,
    finalSec: manifest?.final?.durationSec ?? null,
    line: manifest?.line?.text ?? null,
    attempts: Object.fromEntries(
      (manifest?.stages ?? []).map((stage) => [stage.name, stage.attempts]),
    ),
    notPassed: (manifest?.stages ?? []).flatMap((stage) =>
      stage.gates
        .filter((gate) => gate.verdict !== "pass")
        .map((gate) => ({ gate: gate.gate, verdict: gate.verdict, attempt: gate.attempt })),
    ),
    failure:
      manifest?.failure === undefined
        ? null
        : {
            stage: manifest.failure.stage,
            gate: manifest.failure.gate,
            message: manifest.failure.message,
          },
  };
  if (manifest === null && exitCode !== expectedExit) {
    // Nothing on disk to explain it: keep the end of what the command printed.
    result.failure = { stage: "unknown", gate: null, message: output.slice(-600) };
  }
  return result;
}

function summarize(results: IdeaResult[]) {
  const paid = results.filter((r) => r.expect === "pass");
  const passed = paid.filter((r) => r.asExpected);
  const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const stages = [...new Set(paid.flatMap((r) => Object.keys(r.attempts)))];
  return {
    ideas: results.length,
    asExpected: results.filter((r) => r.asExpected).length,
    videosExpected: paid.length,
    videosMade: passed.length,
    passRate: paid.length === 0 ? null : round(passed.length / paid.length),
    totalCostUsd: round(sum(results.map((r) => r.costUsd))),
    costPerVideoUsd:
      passed.length === 0 ? null : round(sum(passed.map((r) => r.costUsd)) / passed.length),
    wallSecPerVideo:
      passed.length === 0 ? null : Math.round(sum(passed.map((r) => r.wallSec)) / passed.length),
    /** Mean attempts per stage over the runs that were meant to make a video. */
    attemptsPerStage: Object.fromEntries(
      stages.map((stage) => [
        stage,
        round(sum(paid.map((r) => r.attempts[stage] ?? 0)) / Math.max(1, paid.length)),
      ]),
    ),
    failedGates: paid.flatMap((r) =>
      r.failure === null ? [] : [`${r.id}: ${r.failure.stage}/${r.failure.gate ?? "none"}`],
    ),
  };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const setPath = resolve(ROOT, option(argv, "--set", "evals/golden.jsonl"));
  const only = option(argv, "--only", "");
  const maxCostUsd = Number(option(argv, "--max-cost", "1.5"));
  const budgetUsd = Number(option(argv, "--budget", "5"));
  const runsDir = resolve(ROOT, process.env.IDEA_TO_VIDEO_RUNS_DIR ?? "runs");

  let set = await readGolden(setPath);
  if (only !== "") set = set.filter((idea) => only.split(",").includes(idea.id));
  if (argv.includes("--free")) set = set.filter((idea) => idea.expect === "invalid");

  if (argv.includes("--dry-run")) {
    for (const idea of set) {
      console.log(
        `${idea.id.padEnd(16)} ${idea.mode.padEnd(9)} expect ${idea.expect.padEnd(7)} ${idea.why}`,
      );
    }
    const paid = set.filter((idea) => idea.expect === "pass").length;
    console.log(
      `\n${set.length} ideas, ${paid} of them paid: at most ${(paid * maxCostUsd).toFixed(2)} USD, ` +
        `stopped by the budget of ${budgetUsd.toFixed(2)} USD.`,
    );
    return 0;
  }
  if (!process.env.OPENROUTER_API_KEY && set.some((idea) => idea.expect === "pass")) {
    console.error("OPENROUTER_API_KEY is not set: put it in .env (git-ignored) or export it.");
    return 2;
  }

  const results: IdeaResult[] = [];
  const skipped: string[] = [];
  let spentUsd = 0;
  for (const idea of set) {
    if (idea.expect === "pass" && spentUsd + maxCostUsd > budgetUsd + 1e-9) {
      skipped.push(idea.id);
      continue;
    }
    console.log(`[eval] ${idea.id}: running (${spentUsd.toFixed(2)} USD spent so far)`);
    const result = await evaluate(idea, maxCostUsd, runsDir);
    spentUsd += result.costUsd;
    results.push(result);
    console.log(
      `[eval] ${idea.id}: exit ${result.exitCode}, ${result.status}, ` +
        `${result.costUsd.toFixed(3)} USD, ${result.wallSec.toFixed(0)} s` +
        (result.asExpected ? "" : "  <-- NOT as expected") +
        (result.failure === null ? "" : `\n       ${redact(result.failure.message).slice(0, 300)}`),
    );
  }

  const startedAt = new Date().toISOString();
  const report = {
    startedAt,
    commit: currentCommit(),
    set: setPath.slice(ROOT.length + 1),
    maxCostUsd,
    budgetUsd,
    skippedForBudget: skipped,
    summary: summarize(results),
    results,
  };
  const outDir = resolve(ROOT, "evals/results");
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, `${startedAt.replace(/[:.]/g, "-")}.json`);
  await writeFile(outPath, `${redact(JSON.stringify(report, null, 2))}\n`);
  console.log(`\n${JSON.stringify(report.summary, null, 2)}`);
  if (skipped.length > 0) console.log(`Not run, the budget was reached: ${skipped.join(", ")}`);
  console.log(`Written to ${outPath.slice(ROOT.length + 1)}`);
  return results.every((result) => result.asExpected) && skipped.length === 0 ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(redact(error instanceof Error ? (error.stack ?? error.message) : String(error)));
    process.exitCode = 1;
  },
);
