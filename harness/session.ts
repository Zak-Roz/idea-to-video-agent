/**
 * One headless agent session: how it is started, what it is allowed to do,
 * and what is recorded about it.
 *
 * The limits are set here, outside the agent, and none of them depends on the
 * agent's cooperation:
 * - a fresh environment with no API keys and no git credentials;
 * - the operating-system sandbox: protected paths are read-only for every
 *   process the agent starts, `.env` cannot be read, and the network is closed
 *   except for the package registry and documentation;
 * - the guard hook, which blocks the same things for the file tools and
 *   explains the rule;
 * - a cap on turns, on estimated spend and on wall-clock time.
 */
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, resolve } from "node:path";
import { PROTECTED_PATHS, RUNNER_OWNED_PATHS } from "./contract.js";
import { ROOT } from "./lib.js";

export interface SessionLimits {
  model: string;
  maxTurns: number;
  budgetUsd: number;
  timeoutMin: number;
}

export interface SessionOutcome {
  /** `success`, an `error_*` subtype from the agent, `timeout`, or `no_result`. */
  result: string;
  isError: boolean;
  turns: number;
  costUsd: number;
  durationMs: number;
  sandboxed: boolean;
  model: string;
  /** The agent's closing message, if it got that far. */
  summary: string;
}

/** Documentation an agent may read. Everything else on the network is closed. */
const DOC_DOMAINS = [
  "openrouter.ai",
  "docs.langchain.com",
  "reference.langchain.com",
  "langchain-ai.github.io",
  "zod.dev",
  "vitest.dev",
  "nodejs.org",
  "ffmpeg.org",
];

const GUARDED_TOOLS = "Read|Edit|Write|MultiEdit|NotebookEdit|Bash";

export function agentSettings(): Record<string, unknown> {
  const inRepo = (path: string): string => resolve(ROOT, path);
  return {
    // Commits belong to the repository's owner: no co-author trailer, no "generated with" line.
    attribution: { commit: "", pr: "" },
    permissions: {
      allow: ["Read", "Edit", "Write", "Bash", ...DOC_DOMAINS.map((d) => `WebFetch(domain:${d})`)],
      deny: ["Read(./.env)", "Read(./.env.local)"],
    },
    hooks: {
      PreToolUse: [
        {
          matcher: GUARDED_TOOLS,
          hooks: [{ type: "command", command: `node "${inRepo("harness/guard.mjs")}"` }],
        },
      ],
    },
    sandbox: {
      enabled: true,
      filesystem: {
        denyWrite: [
          ...[...PROTECTED_PATHS, ...RUNNER_OWNED_PATHS].map(inRepo),
          // The contract tag and the repository's own configuration.
          inRepo(".git/refs/tags"),
          inRepo(".git/packed-refs"),
          inRepo(".git/config"),
          inRepo(".git/hooks"),
        ],
        denyRead: [inRepo(".env"), inRepo(".env.local")],
        allowWrite: [resolve(homedir(), ".npm")],
      },
      network: { allowedDomains: ["registry.npmjs.org", ...DOC_DOMAINS] },
    },
  };
}

/**
 * The environment of an agent session is built from nothing. Whatever the
 * person's shell holds (API keys, GitHub tokens) is not passed on.
 * `HARNESS_PASS_ENV=NAME1,NAME2` adds variables by name when a set-up needs them.
 */
export function agentEnv(limits: SessionLimits): NodeJS.ProcessEnv {
  const keep = ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG", "LC_ALL"];
  const extra = (process.env.HARNESS_PASS_ENV ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const env: NodeJS.ProcessEnv = {};
  for (const name of [...keep, ...extra]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    TERM: "dumb",
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    CLAUDE_CODE_MAX_TURNS: String(limits.maxTurns),
    // Notes Claude Code keeps about this project for its owner are not for the agent.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    // No credentials: an agent can commit, and cannot push.
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "gc.auto",
    GIT_CONFIG_VALUE_1: "0",
  };
}

export function agentArgs(prompt: string, limits: SessionLimits, settingsPath: string): string[] {
  return [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    limits.model,
    "--max-budget-usd",
    String(limits.budgetUsd),
    // Nothing is ever asked: what is not allowed is refused and the agent is told so.
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--tools",
    "Bash,Edit,Read,Write,WebFetch",
    "--settings",
    settingsPath,
    // Only this repository's settings: none of the person's plugins, skills or servers.
    "--setting-sources",
    "project",
    "--strict-mcp-config",
    "--disable-slash-commands",
  ];
}

/**
 * Logs are committed, so anything shaped like a key is removed from them, and
 * so is what a stored log must not say about the machine it was made on: where the
 * repository lies, the home directory, and the account name. The repository
 * becomes `<repo>` in every form it is written in, the home directory `~`,
 * and the account name in a file listing `user`.
 */
export function redact(text: string): string {
  const home = homedir();
  const account = userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    text
      .replaceAll(ROOT, "<repo>")
      .replaceAll(ROOT.startsWith(home) ? `~${ROOT.slice(home.length)}` : ROOT, "<repo>")
      // Claude Code names a project's folder after its path, slashes as dashes.
      .replaceAll(ROOT.replaceAll("/", "-"), "-repo")
      .replaceAll(home, "~")
      // The owner column of `ls -l`.
      .replace(new RegExp(`\\b${account}(\\s+(?:staff|wheel|admin|root))`, "g"), "user$1")
      .replace(/sk-(or|ant)-[A-Za-z0-9_-]{8,}/g, "sk-$1-[REDACTED]")
      .replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, "gh_[REDACTED]")
  );
}

interface StreamEvent {
  type?: string;
  subtype?: string;
  model?: string;
  sandbox_enabled?: boolean;
  is_error?: boolean;
  num_turns?: number;
  total_cost_usd?: number;
  duration_ms?: number;
  result?: string;
}

/**
 * Runs the agent and writes its event stream, redacted, to `transcriptPath`.
 * Resolves when the process ends or the time limit kills it; never rejects
 * for an agent failure.
 */
export async function runAgentSession(options: {
  command: string;
  prompt: string;
  limits: SessionLimits;
  transcriptPath: string;
  settingsPath: string;
}): Promise<SessionOutcome> {
  await mkdir(dirname(options.transcriptPath), { recursive: true });
  await writeFile(options.settingsPath, `${JSON.stringify(agentSettings(), null, 2)}\n`);
  const transcript = createWriteStream(options.transcriptPath);
  const started = Date.now();

  const outcome: SessionOutcome = {
    result: "no_result",
    isError: true,
    turns: 0,
    costUsd: 0,
    durationMs: 0,
    sandboxed: false,
    model: options.limits.model,
    summary: "",
  };

  const onLine = (line: string): void => {
    if (line.trim() === "") return;
    transcript.write(`${redact(line)}\n`);
    let event: StreamEvent;
    try {
      event = JSON.parse(line) as StreamEvent;
    } catch {
      return;
    }
    if (event.type === "system" && event.subtype === "init") {
      outcome.sandboxed = event.sandbox_enabled === true;
      outcome.model = event.model ?? outcome.model;
    }
    if (event.type === "result") {
      outcome.result = event.subtype ?? "unknown";
      outcome.isError = event.is_error === true;
      outcome.turns = event.num_turns ?? 0;
      outcome.costUsd = event.total_cost_usd ?? 0;
      outcome.summary = redact(event.result ?? "");
    }
  };

  let timedOut = false;
  await new Promise<void>((done) => {
    const child = spawn(
      options.command,
      agentArgs(options.prompt, options.limits, options.settingsPath),
      { cwd: ROOT, env: agentEnv(options.limits), stdio: ["ignore", "pipe", "pipe"] },
    );
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }, options.limits.timeoutMin * 60_000);

    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        onLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      transcript.write(
        `${JSON.stringify({ type: "stderr", text: redact(chunk.toString("utf8")) })}\n`,
      );
    });
    child.on("error", (error) => {
      transcript.write(`${JSON.stringify({ type: "spawn_error", text: String(error) })}\n`);
      clearTimeout(timer);
      done();
    });
    child.on("close", () => {
      if (buffer !== "") onLine(buffer);
      clearTimeout(timer);
      done();
    });
  });

  await new Promise<void>((done) => transcript.end(done));
  outcome.durationMs = Date.now() - started;
  if (timedOut) {
    outcome.result = "timeout";
    outcome.isError = true;
  }
  return outcome;
}
