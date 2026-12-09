#!/usr/bin/env node
// Guard hook for agent sessions. Claude Code runs it before every tool call
// (PreToolUse) and passes the call as JSON on stdin. Printing a "deny"
// decision blocks the call and shows the reason to the agent.
//
// It is the first line of defence, and it explains the rule at the moment the
// agent is about to break it. It is not the guarantee: a shell command can
// write a file in ways no pattern will catch. The guarantee is the runner,
// which compares the protected files with the contract tag after every
// session and throws the session away if they differ.
import { readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const config = JSON.parse(readFileSync(resolve(here, "protected.json"), "utf8"));

const SECRET_FILE = /(^|\/)\.env(\.(?!example$)[^/]*)?$/;
const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function covers(base, path) {
  return path === base || path.startsWith(`${base}/`);
}

function repoPath(path, cwd) {
  return relative(root, resolve(cwd ?? root, path))
    .split(sep)
    .join("/");
}

function deny(reason) {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })}\n`,
  );
  process.exit(0);
}

const CONTRACT_HELP =
  "It is part of the locked contract and only a person may change it. If you believe it is " +
  "wrong, describe the problem in agent-notes/CONTRACT-ISSUES.md and carry on with other work. " +
  "A session that changes a protected file is discarded by the runner.";

function checkPath(tool, rawPath, cwd) {
  const path = repoPath(rawPath, cwd);
  if (SECRET_FILE.test(path)) {
    deny(`${path} may hold an API key. Agents do not read or write it; use .env.example.`);
  }
  if (tool === "Read") return;
  if (path.startsWith("..")) {
    deny(`${rawPath} is outside the repository. Only files inside it may be changed.`);
  }
  if (config.protected.some((base) => covers(base, path))) {
    deny(`${path} may not be changed. ${CONTRACT_HELP}`);
  }
  if (config.runnerOwned.some((base) => covers(base, path))) {
    deny(`${path} is written by the runner. Put your own notes under agent-notes/.`);
  }
}

const BASH_RULES = [
  {
    pattern:
      /\bgit\b[^|;&\n]*\s(push|tag|remote|rebase|reset|filter-branch|update-ref|switch|branch|worktree|config|clean)\b/,
    reason:
      "This git command changes history, branches or remotes. In a session, use only: git status, diff, log, show, add, commit, mv, rm, restore. The runner owns everything else.",
  },
  {
    pattern: /\bgit\b[^|;&\n]*\s(--amend|--no-verify)\b/,
    reason: "Make a new commit instead of amending, and do not skip checks.",
  },
  {
    pattern: /(^|[\s;&|(])gh\s/,
    reason: "The GitHub CLI is not available in agent sessions. Publishing is done by a person.",
  },
  {
    pattern: /(^|[\s"'=/])\.env(?!\.example)(?![\w-])/,
    reason: "This command mentions .env, which may hold an API key. Use .env.example.",
  },
  {
    pattern: /OPENROUTER_API_KEY\s*=\s*\S/,
    reason: "Agent sessions run without an API key. Offline work uses the fake providers.",
  },
];

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  // Not a hook call we understand: make no decision.
  process.exit(0);
}

const tool = input.tool_name;
const toolInput = input.tool_input ?? {};

if (tool === "Read" || FILE_TOOLS.has(tool)) {
  const path = toolInput.file_path ?? toolInput.notebook_path;
  if (typeof path === "string") checkPath(tool, path, input.cwd);
}

if (tool === "Bash" && typeof toolInput.command === "string") {
  for (const rule of BASH_RULES) {
    if (rule.pattern.test(toolInput.command)) deny(rule.reason);
  }
}

process.exit(0);
