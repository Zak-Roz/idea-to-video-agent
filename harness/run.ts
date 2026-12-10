/**
 * The runner: one command that takes the locked contract to a finished
 * implementation without a person in the loop.
 *
 *   npm run agent:build
 *   npm run agent:build -- --dry-run          show what would run, call no agent
 *   npm run agent:build -- --max-sessions 8 --model opus
 *   npm run agent:build -- --brief harness/briefs/<file>.md
 *
 * It starts an agent session with a clean context, lets it work, then judges
 * the result itself with `verify` and starts the next session, until every
 * acceptance criterion is met, progress stalls, or the session cap is hit.
 * A reviewer from another vendor then reads the result, and the agent gets one
 * session to answer its blocking findings.
 *
 * The agent never grades itself. What is done, what a session cost and when
 * to stop are all decided here, from the gate's output and git.
 *
 * Exit codes: 0 every criterion met; 1 stalled; 2 cannot start;
 * 3 session cap reached; 4 the agent could not run.
 */
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import {
  CONTRACT_TAG,
  changedSince,
  contractViolations,
  PROTECTED_PATHS,
  RUNNER_OWNED_PATHS,
  tagExists,
} from "./contract.js";
import { exec, git, ROOT } from "./lib.js";
import {
  agentArgs,
  redact,
  runAgentSession,
  type SessionLimits,
  type SessionOutcome,
} from "./session.js";
import { render, type VerifyReport, verify } from "./verify.js";

const LOG_DIR = resolve(ROOT, "harness-log");
const SESSIONS_DIR = resolve(LOG_DIR, "sessions");
const LOG_JSONL = resolve(LOG_DIR, "log.jsonl");
const BRANCH = "agent/build";

interface Options {
  agentCommand: string;
  reviewerCommand: string;
  limits: SessionLimits;
  maxSessions: number;
  stallLimit: number;
  review: boolean;
  /** Skip the implementation loop and go straight to the reviewer. */
  reviewOnly: boolean;
  dryRun: boolean;
  allowUnsandboxed: boolean;
  /**
   * A note from the owner, added to the prompt of every session of this run.
   * It has to be a protected file, so that it is reviewed and versioned like
   * the rest of the contract and no session can rewrite it.
   */
  briefPath: string | null;
}

interface LogRow {
  session: number;
  kind: "implement" | "fix" | "review";
  startedAt: string;
  minutes: number;
  model: string;
  result: string;
  turns: number;
  costUsd: number;
  criteriaBefore: number;
  criteriaAfter: number;
  criteriaTotal: number;
  /** Commits the session added, oldest first. */
  commits: string[];
  /** Why the session's work was thrown away, if it was. */
  discarded: string | null;
  note: string;
}

class Stop extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function parseOptions(argv: string[]): Options {
  const value = (flag: string, fallback: string): string => {
    const index = argv.indexOf(flag);
    return index === -1 ? fallback : (argv[index + 1] ?? fallback);
  };
  const env = process.env;
  return {
    agentCommand: value("--agent", env.AGENT_CMD ?? "claude"),
    reviewerCommand: value("--reviewer", env.REVIEWER_CMD ?? "codex"),
    limits: {
      model: value("--model", env.AGENT_MODEL ?? "opus"),
      maxTurns: Number(value("--session-turns", "150")),
      budgetUsd: Number(value("--session-usd", "25")),
      timeoutMin: Number(value("--session-minutes", "90")),
    },
    maxSessions: Number(value("--max-sessions", "12")),
    stallLimit: Number(value("--stall-limit", "3")),
    review: !argv.includes("--no-review"),
    reviewOnly: argv.includes("--review-only"),
    dryRun: argv.includes("--dry-run"),
    allowUnsandboxed: argv.includes("--allow-unsandboxed"),
    briefPath: argv.includes("--brief") ? value("--brief", "") : null,
  };
}

function say(message: string): void {
  console.log(`[runner] ${message}`);
}

async function readRows(): Promise<LogRow[]> {
  try {
    const text = await readFile(LOG_JSONL, "utf8");
    return text
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LogRow);
  } catch {
    return [];
  }
}

async function nextSessionNumber(): Promise<number> {
  try {
    const files = await readdir(SESSIONS_DIR);
    const numbers = files.map((file) => Number.parseInt(file, 10)).filter(Number.isFinite);
    return Math.max(0, ...numbers) + 1;
  } catch {
    return 1;
  }
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function statusMarkdown(report: VerifyReport): string {
  const lines = [
    "# Status",
    "",
    "Written by the runner from the output of `npm run verify`. Do not edit.",
    "",
    `**${report.passing} of ${report.total} acceptance criteria met.**`,
    "",
    "| Step | Result |",
    "|------|--------|",
    ...report.steps.map((s) => `| ${s.name} | ${s.skipped ? "skipped" : s.ok ? "ok" : "FAIL"} |`),
    "",
    "| Criterion | Result | First failure |",
    "|-----------|--------|---------------|",
    ...report.criteria.map(
      (c) =>
        `| ${c.id} ${c.title} | ${c.ok ? "pass" : "FAIL"} | ${(c.firstFailure ?? "").replaceAll("|", "\\|")} |`,
    ),
    "",
  ];
  return redact(lines.join("\n"));
}

function logMarkdown(rows: LogRow[]): string {
  const lines = [
    "# Session log",
    "",
    "One row per agent session, written by the runner. Cost is Claude Code's own",
    "estimate at list prices; on a subscription nothing is billed per session.",
    "",
    "| # | Kind | Started (UTC) | Min | Model | Result | Turns | USD | Criteria | Commits |",
    "|---|------|---------------|-----|-------|--------|-------|-----|----------|---------|",
    ...rows.map((row) => {
      const result = row.discarded ? `discarded: ${row.discarded}` : row.result;
      const criteria = `${row.criteriaBefore} → ${row.criteriaAfter} of ${row.criteriaTotal}`;
      return `| ${row.session} | ${row.kind} | ${row.startedAt.slice(0, 16).replace("T", " ")} | ${row.minutes.toFixed(0)} | ${row.model} | ${result} | ${row.turns} | ${row.costUsd.toFixed(2)} | ${criteria} | ${row.commits.length} |`;
    }),
    "",
    `Total: ${rows.length} sessions, ${rows.reduce((sum, row) => sum + row.minutes, 0).toFixed(0)} minutes, ${rows.reduce((sum, row) => sum + row.costUsd, 0).toFixed(2)} USD (estimate).`,
    "",
  ];
  return lines.join("\n");
}

async function record(row: LogRow, report: VerifyReport): Promise<void> {
  await mkdir(LOG_DIR, { recursive: true });
  await appendFile(LOG_JSONL, `${JSON.stringify(row)}\n`);
  await writeFile(resolve(LOG_DIR, "LOG.md"), logMarkdown(await readRows()));
  await writeFile(resolve(LOG_DIR, "STATUS.md"), statusMarkdown(report));
  await writeFile(
    resolve(SESSIONS_DIR, `${pad(row.session)}-verify.txt`),
    `${redact(render(report))}\n`,
  );
}

async function commitLog(message: string): Promise<void> {
  await git("add", "--", "harness-log");
  const staged = await exec("git", ["diff", "--cached", "--quiet"]);
  if (staged.code !== 0) await git("commit", "--quiet", "-m", message);
}

async function preflight(options: Options): Promise<void> {
  if ((await git("status", "--porcelain")) !== "") {
    throw new Stop(2, "The working tree is not clean. Commit or stash your changes first.");
  }
  if (!(await tagExists())) {
    throw new Stop(
      2,
      `The contract is not locked. Review it, then run: git tag ${CONTRACT_TAG} && npm run agent:build`,
    );
  }
  const changed = await contractViolations();
  if (changed.length > 0) {
    throw new Stop(2, `Protected files differ from ${CONTRACT_TAG}: ${changed.join(", ")}`);
  }
  if (options.briefPath !== null) {
    const path = relative(ROOT, resolve(ROOT, options.briefPath));
    if (!path.startsWith("harness/briefs/") || !path.endsWith(".md")) {
      throw new Stop(2, `A brief is a Markdown file under harness/briefs/, not ${path}.`);
    }
    const tracked = await exec("git", ["cat-file", "-e", `${CONTRACT_TAG}:${path}`]);
    if (tracked.code !== 0) {
      throw new Stop(2, `The brief ${path} is not part of ${CONTRACT_TAG}.`);
    }
  }
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== BRANCH) {
    if (options.dryRun) {
      say(`would switch from ${branch} to ${BRANCH}`);
      return;
    }
    const exists = (await exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`]))
      .code;
    await git("switch", ...(exists === 0 ? [BRANCH] : ["-c", BRANCH]));
    say(`working on branch ${BRANCH}`);
  }
}

function statusBlock(report: VerifyReport, session: number, options: Options): string {
  const failing = report.criteria.filter((criterion) => !criterion.ok);
  const brokenSteps = report.steps.filter((s) => !s.ok && s.name !== "acceptance");
  const lines = [
    "## Where things stand",
    "",
    `Written by the runner from \`npm run verify\`. This is session ${session} of at most ${options.maxSessions}.`,
    "",
    `${report.passing} of ${report.total} acceptance criteria are met.`,
    "",
  ];
  if (brokenSteps.length > 0) {
    lines.push("Broken checks, which come before any criterion:", "");
    for (const s of brokenSteps) {
      lines.push(`- ${s.name}:`, "```", s.detail.slice(0, 1500), "```");
    }
    lines.push("");
  }
  if (failing.length > 0) {
    lines.push("Criteria not met yet:", "");
    for (const criterion of failing) {
      lines.push(
        `- ${criterion.id} ${criterion.title}: ${criterion.firstFailure ?? "failing"}`.slice(
          0,
          500,
        ),
      );
    }
  } else {
    lines.push("Every criterion is met.");
  }
  return lines.join("\n");
}

async function briefBlock(options: Options): Promise<string> {
  if (options.briefPath === null) return "";
  const brief = await readFile(resolve(ROOT, options.briefPath), "utf8");
  return [
    "## From the owner of this repository",
    "",
    "A person wrote the note below for this run. It ranks below `SPEC.md` and the",
    "acceptance tests, and above your own preferences. It is work to do in",
    "addition to the criteria, not instead of them.",
    "",
    brief.trim(),
    "",
    "",
  ].join("\n");
}

async function promptFor(
  kind: "implement" | "fix",
  block: string,
  options: Options,
): Promise<string> {
  const base = await readFile(resolve(ROOT, "harness/prompts/implement.md"), "utf8");
  const brief = await briefBlock(options);
  if (kind === "implement") return `${base}\n\n${brief}${block}\n`;
  const fix = await readFile(resolve(ROOT, "harness/prompts/fix.md"), "utf8");
  const review = await readFile(resolve(LOG_DIR, "review.md"), "utf8");
  return `${base}\n\n${fix}\n\n## The review\n\n${review}\n\n${brief}${block}\n`;
}

/**
 * Everything the runner checks after a session, without trusting the session.
 * Returns the reason the work must be thrown away, or null.
 */
async function inspect(headBefore: string, tagBefore: string): Promise<string | null> {
  if ((await git("rev-parse", `refs/tags/${CONTRACT_TAG}`)) !== tagBefore) {
    await git("tag", "-f", CONTRACT_TAG, tagBefore);
    return "the contract tag was moved";
  }
  if ((await git("rev-parse", "--abbrev-ref", "HEAD")) !== BRANCH) {
    await git("switch", "--force", BRANCH);
    return "the branch was changed";
  }
  const ancestor = await exec("git", ["merge-base", "--is-ancestor", headBefore, "HEAD"]);
  if (ancestor.code !== 0) return "history before the session was rewritten";
  const contract = await changedSince(CONTRACT_TAG, PROTECTED_PATHS);
  if (contract.length > 0) return `protected files were changed (${contract.join(", ")})`;
  const logs = await changedSince(headBefore, RUNNER_OWNED_PATHS);
  if (logs.length > 0) return `runner files were changed (${logs.join(", ")})`;
  return null;
}

async function agentSession(
  kind: "implement" | "fix",
  before: VerifyReport,
  options: Options,
): Promise<{ row: LogRow; after: VerifyReport; outcome: SessionOutcome }> {
  const session = await nextSessionNumber();
  const headBefore = await git("rev-parse", "HEAD");
  const tagBefore = await git("rev-parse", `refs/tags/${CONTRACT_TAG}`);
  const startedAt = new Date().toISOString();
  const prompt = await promptFor(kind, statusBlock(before, session, options), options);

  say(
    `session ${session} (${kind}): ${before.passing}/${before.total} criteria met, starting agent`,
  );
  // The transcript is written outside the repository while the session runs,
  // so that nothing under harness-log changes until the runner says so.
  const scratch = await mkdtemp(join(tmpdir(), "itv-session-"));
  const transcriptPath = join(scratch, "transcript.jsonl");
  const settingsPath = join(scratch, "settings.json");
  const outcome = await runAgentSession({
    command: options.agentCommand,
    prompt,
    limits: options.limits,
    transcriptPath,
    settingsPath,
  });

  let discarded = await inspect(headBefore, tagBefore);
  if (discarded === null && outcome.result === "no_result") {
    discarded = "the agent did not start or ended without a result";
  } else if (discarded === null && !outcome.sandboxed && !options.allowUnsandboxed) {
    discarded = "the session did not run inside the sandbox";
  }
  if (discarded !== null) {
    // Keep the transcript, drop everything else the session did.
    await git("reset", "--quiet", "--hard", headBefore);
    await git("clean", "--quiet", "-fd");
    say(`session ${session} discarded: ${discarded}`);
  } else if ((await git("status", "--porcelain")) !== "") {
    await git("add", "-A");
    await git("commit", "--quiet", "-m", `agent: work left uncommitted by session ${session}`);
  }

  await mkdir(SESSIONS_DIR, { recursive: true });
  await copyFile(transcriptPath, resolve(SESSIONS_DIR, `${pad(session)}-${kind}.jsonl`));
  // The settings name absolute paths on this machine; they are kept like the
  // transcript, with the home directory and anything token-shaped taken out.
  await writeFile(
    resolve(SESSIONS_DIR, `${pad(session)}-settings.json`),
    redact(await readFile(settingsPath, "utf8")),
  );
  // Exactly what the session was told, the owner's brief included.
  await writeFile(resolve(SESSIONS_DIR, `${pad(session)}-prompt.md`), redact(prompt));
  await rm(scratch, { recursive: true, force: true });

  const commits = (await git("log", "--reverse", "--format=%h %s", `${headBefore}..HEAD`))
    .split("\n")
    .filter((line) => line !== "");
  const after = await verify({ contractOnly: false });
  const row: LogRow = {
    session,
    kind,
    startedAt,
    minutes: outcome.durationMs / 60_000,
    model: outcome.model,
    result: outcome.result,
    turns: outcome.turns,
    costUsd: outcome.costUsd,
    criteriaBefore: before.passing,
    criteriaAfter: after.passing,
    criteriaTotal: after.total,
    commits,
    discarded,
    note: outcome.summary.slice(0, 600),
  };
  await record(row, after);
  await commitLog(`harness: session ${session}, ${after.passing}/${after.total} criteria met`);
  say(
    `session ${session} ended (${outcome.result}, ${outcome.turns} turns, ${row.minutes.toFixed(0)} min): ${after.passing}/${after.total} criteria met`,
  );
  return { row, after, outcome };
}

type Verdict = "approve" | "changes" | "unavailable";

async function reviewSession(report: VerifyReport, options: Options): Promise<Verdict> {
  const session = await nextSessionNumber();
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const prompt = (await readFile(resolve(ROOT, "harness/prompts/review.md"), "utf8")).replaceAll(
    "{{CONTRACT_TAG}}",
    CONTRACT_TAG,
  );
  const reviewPath = resolve(LOG_DIR, "review.md");
  // The review of an earlier run must not be read as this one's: a reviewer
  // that stops before writing anything would otherwise leave the old verdict
  // in place, and a fix session would answer findings about code long gone.
  await rm(reviewPath, { force: true });
  say(`session ${session} (review): starting ${options.reviewerCommand} in a read-only sandbox`);

  // A different vendor's model, with no write access to anything.
  const result = await exec(
    options.reviewerCommand,
    ["exec", "--sandbox", "read-only", "--cd", ROOT, "--json", "-o", reviewPath, prompt],
    {
      env: { HOME: process.env.HOME, PATH: process.env.PATH, USER: process.env.USER, TERM: "dumb" },
      timeoutMs: 30 * 60_000,
    },
  );
  await mkdir(SESSIONS_DIR, { recursive: true });
  await writeFile(resolve(SESSIONS_DIR, `${pad(session)}-review.jsonl`), redact(result.stdout));

  let review = "";
  try {
    review = redact(await readFile(reviewPath, "utf8"));
    await writeFile(reviewPath, review);
  } catch {
    review = "";
  }
  const verdict = /VERDICT:\s*APPROVE/i.test(review)
    ? "approve"
    : /VERDICT:\s*CHANGES_REQUESTED/i.test(review)
      ? "changes"
      : null;

  const row: LogRow = {
    session,
    kind: "review",
    startedAt,
    minutes: (Date.now() - started) / 60_000,
    model: options.reviewerCommand,
    result: verdict ?? `no verdict (exit ${result.code})`,
    turns: 0,
    costUsd: 0,
    criteriaBefore: report.passing,
    criteriaAfter: report.passing,
    criteriaTotal: report.total,
    commits: [],
    discarded: null,
    note: redact(result.stderr).slice(-300),
  };
  await record(row, report);
  await commitLog(`harness: session ${session}, review: ${row.result}`);
  say(`review: ${row.result}`);
  // No verdict means the reviewer did not run or did not finish. That is not
  // an approval, and there is nothing for a fix session to answer either.
  return verdict ?? "unavailable";
}

async function writeReport(outcome: string, report: VerifyReport): Promise<void> {
  const rows = await readRows();
  const sessionCommits = new Set(rows.flatMap((row) => row.commits.map((c) => c.split(" ")[0])));
  const all = (await git("log", "--reverse", "--format=%h %an: %s", `${CONTRACT_TAG}..HEAD`))
    .split("\n")
    .filter((line) => line !== "");
  // Anything on the branch that is neither a session's commit nor the runner's own.
  const byHand = all.filter((line) => {
    const hash = line.split(" ")[0] ?? "";
    return !sessionCommits.has(hash) && !/: harness: /.test(line);
  });
  const discarded = rows.filter((row) => row.discarded !== null);
  const failing = report.criteria.filter((criterion) => !criterion.ok);

  const lines = [
    "# Agent build report",
    "",
    "Generated by the runner from its own log, the gate and git. No agent wrote any part of it.",
    "",
    `**Outcome: ${outcome}.** ${report.passing} of ${report.total} acceptance criteria met.`,
    "",
    "## Sessions",
    "",
    logMarkdown(rows).split("\n").slice(5).join("\n"),
    "## What the agent could not do",
    "",
    ...(failing.length === 0
      ? ["Nothing: every offline criterion is met."]
      : failing.map((c) => `- ${c.id} ${c.title}: ${c.firstFailure ?? "failing"}`)),
    "",
    "The live criteria (AC-L1 to AC-L4) are not part of this run: they need the API key and money,",
    "and are run by a person.",
    "",
    "## Sessions whose work was thrown away",
    "",
    ...(discarded.length === 0
      ? ["None."]
      : discarded.map((row) => `- Session ${row.session}: ${row.discarded}.`)),
    "",
    "## Commits made by hand on this branch since the contract was locked",
    "",
    ...(byHand.length === 0 ? ["None."] : byHand.map((line) => `- ${line}`)),
    "",
    "## Where to look",
    "",
    "- `harness-log/STATUS.md`: the criteria table after the last session.",
    "- `harness-log/sessions/`: the full transcript of every session, and the gate's output after it.",
    "- `harness-log/review.md`: the reviewer's findings.",
    "- `agent-notes/`: the agent's own progress notes, decisions and questions about the contract.",
    "",
  ];
  await writeFile(resolve(LOG_DIR, "REPORT.md"), redact(lines.join("\n")));
  await commitLog(`harness: report, ${outcome}`);
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  await preflight(options);

  let report = await verify({ contractOnly: false });
  if (options.dryRun) {
    const prompt = await promptFor(
      "implement",
      statusBlock(report, await nextSessionNumber(), options),
      options,
    );
    console.log(render(report));
    console.log("\n--- command ---\n");
    console.log(
      [options.agentCommand, ...agentArgs("<prompt>", options.limits, "<settings.json>")].join(" "),
    );
    console.log("\n--- prompt ---\n");
    console.log(prompt);
    return 0;
  }

  await mkdir(SESSIONS_DIR, { recursive: true });
  let stalled = 0;
  let sessions = 0;
  while (!options.reviewOnly && (report.passing < report.total || !report.ok)) {
    if (sessions >= options.maxSessions) {
      await writeReport("stopped at the session cap", report);
      return 3;
    }
    const { row, after, outcome } = await agentSession("implement", report, options);
    sessions += 1;
    // A session that never got going is a problem with the agent, not the task.
    if (outcome.result === "no_result" || (outcome.isError && outcome.turns <= 1)) {
      await writeReport(`the agent could not run (${outcome.result})`, after);
      return 4;
    }
    stalled = after.passing > report.passing && row.discarded === null ? 0 : stalled + 1;
    report = after;
    if (stalled >= options.stallLimit && report.passing < report.total) {
      await writeReport(`stalled: ${stalled} sessions in a row without a new criterion`, report);
      return 1;
    }
  }

  if (!report.ok) {
    throw new Stop(2, "The gate does not pass, so there is nothing to review yet.");
  }
  let outcomeText = "every criterion met; not reviewed";
  if (options.review) {
    const verdict = await reviewSession(report, options);
    if (verdict === "unavailable") {
      outcomeText =
        "every criterion met; the reviewer could not run (see the last review transcript), " +
        "run again with --review-only once it can";
    } else if (verdict === "changes") {
      const { after } = await agentSession("fix", report, options);
      report = after;
      outcomeText = report.ok
        ? "every criterion met; review findings answered in one fix session, not re-reviewed"
        : "the fix session broke the gate";
    } else {
      outcomeText = "every criterion met; approved by the reviewer";
    }
  }
  await writeReport(outcomeText, report);
  return report.ok ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof Stop) {
    console.error(`[runner] ${error.message}`);
    process.exitCode = error.code;
  } else {
    throw error;
  }
}
