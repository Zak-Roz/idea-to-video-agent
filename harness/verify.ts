/**
 * The gate. One command that says whether the repository meets the contract.
 *
 *   npm run verify                    everything, including the acceptance criteria
 *   npm run verify -- --contract-only only what must be green before any implementation exists
 *   npm run verify -- --json out.json also write the result as JSON
 *
 * This script is the only judge of progress: the runner reads its result, and
 * an agent's own account of what works is never used. It calls the tools
 * directly rather than through package.json scripts, which an agent can edit.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { checkArchitecture } from "./architecture.js";
import { CONTRACT_TAG, contractViolations, tagExists } from "./contract.js";
import { bin, exec, ROOT } from "./lib.js";

export interface StepResult {
  name: string;
  ok: boolean;
  skipped: boolean;
  detail: string;
}

export interface CriterionResult {
  id: string;
  title: string;
  ok: boolean;
  tests: number;
  failed: number;
  firstFailure: string | null;
}

export interface VerifyReport {
  ok: boolean;
  contractOnly: boolean;
  steps: StepResult[];
  criteria: CriterionResult[];
  passing: number;
  total: number;
}

interface VitestFile {
  name: string;
  status: string;
  message: string;
  assertionResults: { status: string; fullName: string; failureMessages: string[] }[];
}

interface VitestRun {
  files: VitestFile[];
  /** Set when vitest produced no report at all. */
  crash: string | null;
}

function tail(text: string, lines: number): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").slice(0, 200);
}

/** "suite name test name: Error: message" without the repeated suite name. */
function failureOf(test: { fullName: string; failureMessages: string[] }): string {
  return `${test.fullName}: ${firstLine(test.failureMessages[0] ?? "")}`.slice(0, 260);
}

async function hasTests(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(resolve(ROOT, dir), { recursive: true });
    return entries.some((entry) => entry.endsWith(".test.ts"));
  } catch {
    return false;
  }
}

async function runVitest(dir: string): Promise<VitestRun> {
  const out = await mkdtemp(join(tmpdir(), "itv-verify-"));
  const file = join(out, "report.json");
  try {
    const result = await exec(bin("vitest"), [
      "run",
      dir,
      "--reporter=json",
      `--outputFile=${file}`,
    ]);
    try {
      const report = JSON.parse(await readFile(file, "utf8")) as { testResults: VitestFile[] };
      return { files: report.testResults, crash: null };
    } catch {
      return { files: [], crash: tail(`${result.stdout}\n${result.stderr}`, 30) };
    }
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

function summarize(run: VitestRun): { ok: boolean; detail: string } {
  if (run.crash !== null) return { ok: false, detail: run.crash };
  const tests = run.files.flatMap((file) => file.assertionResults);
  const failed = tests.filter((test) => test.status === "failed");
  const brokenFiles = run.files.filter((file) => file.status !== "passed");
  if (failed.length === 0 && brokenFiles.length === 0) {
    return { ok: true, detail: `${tests.length} tests` };
  }
  const first = failed[0];
  const reason = first
    ? failureOf(first)
    : firstLine(brokenFiles[0]?.message ?? "a test file failed to load");
  return { ok: false, detail: `${failed.length} of ${tests.length} tests failed. ${reason}` };
}

function criterionOf(file: VitestFile): CriterionResult | null {
  const match = /^ac-(\d+)-(.+)\.test\.ts$/.exec(basename(file.name));
  if (!match) return null;
  const failed = file.assertionResults.filter((test) => test.status === "failed");
  const passed = file.assertionResults.filter((test) => test.status === "passed");
  // A criterion is met only when every one of its tests ran and passed.
  const ok =
    file.status === "passed" &&
    failed.length === 0 &&
    passed.length === file.assertionResults.length;
  const first = failed[0];
  return {
    id: `AC-${match[1]}`,
    title: (match[2] ?? "").replaceAll("-", " "),
    ok,
    tests: file.assertionResults.length,
    failed: file.assertionResults.length - passed.length,
    firstFailure: ok ? null : first ? failureOf(first) : firstLine(file.message || "did not run"),
  };
}

export async function verify(options: { contractOnly: boolean }): Promise<VerifyReport> {
  const steps: StepResult[] = [];
  const step = (name: string, ok: boolean, detail: string, skipped = false): void => {
    steps.push({ name, ok, skipped, detail });
  };

  if (await tagExists()) {
    const changed = await contractViolations();
    step(
      "contract",
      changed.length === 0,
      changed.length === 0
        ? `protected files match ${CONTRACT_TAG}`
        : `protected files differ from ${CONTRACT_TAG}: ${changed.join(", ")}`,
    );
  } else {
    step(
      "contract",
      true,
      `tag ${CONTRACT_TAG} does not exist yet: the contract is not locked`,
      true,
    );
  }

  const typecheck = await exec(bin("tsc"), ["--noEmit"]);
  step("typecheck", typecheck.code === 0, tail(`${typecheck.stdout}\n${typecheck.stderr}`, 25));

  const lint = await exec(bin("biome"), ["ci", "--colors=off", "."]);
  step("lint", lint.code === 0, tail(`${lint.stdout}\n${lint.stderr}`, 25));

  const violations = await checkArchitecture();
  step(
    "architecture",
    violations.length === 0,
    violations.map((v) => `${v.file}:${v.line} ${v.rule}\n    ${v.text}`).join("\n"),
  );

  const fakes = summarize(await runVitest("test/fakes"));
  step("fakes", fakes.ok, fakes.detail);

  const criteria: CriterionResult[] = [];
  if (!options.contractOnly) {
    if (await hasTests("test/unit")) {
      const unit = summarize(await runVitest("test/unit"));
      step("unit", unit.ok, unit.detail);
    } else {
      step("unit", true, "no tests under test/unit", true);
    }

    const acceptance = await runVitest("test/acceptance");
    for (const file of acceptance.files) {
      const criterion = criterionOf(file);
      if (criterion) criteria.push(criterion);
    }
    const staticOk = steps
      .filter((s) => ["typecheck", "lint", "architecture"].includes(s.name))
      .every((s) => s.ok);
    criteria.push({
      id: "AC-16",
      title: "typecheck, lint and architecture rules",
      ok: staticOk,
      tests: 3,
      failed: staticOk ? 0 : 1,
      firstFailure: staticOk ? null : "see the typecheck, lint and architecture steps",
    });
    criteria.sort((a, b) => a.id.localeCompare(b.id));

    const met = criteria.filter((criterion) => criterion.ok).length;
    step(
      "acceptance",
      acceptance.crash === null && met === criteria.length,
      acceptance.crash ?? `${met} of ${criteria.length} criteria met`,
    );
  }

  return {
    ok: steps.every((s) => s.ok),
    contractOnly: options.contractOnly,
    steps,
    criteria,
    passing: criteria.filter((criterion) => criterion.ok).length,
    total: criteria.length,
  };
}

export function render(report: VerifyReport): string {
  const out: string[] = [];
  for (const s of report.steps) {
    const mark = s.skipped ? "skip" : s.ok ? "ok  " : "FAIL";
    const oneLine = s.ok || s.skipped ? ` ${firstLine(s.detail)}` : "";
    out.push(`${mark}  ${s.name}${oneLine}`);
    if (!s.ok && s.detail.trim() !== "") {
      out.push(...s.detail.split("\n").map((line) => `      ${line}`));
    }
  }
  if (report.criteria.length > 0) {
    out.push("", "Acceptance criteria:");
    for (const criterion of report.criteria) {
      out.push(`  ${criterion.ok ? "pass" : "FAIL"}  ${criterion.id}  ${criterion.title}`);
      if (criterion.firstFailure) out.push(`        ${criterion.firstFailure}`);
    }
    out.push("", `${report.passing} of ${report.total} criteria met.`);
  }
  out.push("", report.ok ? "VERIFY: PASS" : "VERIFY: FAIL");
  return out.join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const contractOnly = args.includes("--contract-only");
  const jsonIndex = args.indexOf("--json");
  const jsonPath = jsonIndex === -1 ? undefined : args[jsonIndex + 1];

  const report = await verify({ contractOnly });
  if (jsonPath !== undefined) {
    await writeFile(resolve(jsonPath), `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(render(report));
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  await main();
}
