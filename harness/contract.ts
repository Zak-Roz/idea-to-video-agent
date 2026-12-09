/**
 * The locked contract: which files an implementing agent may not change, and
 * how to tell whether one has been changed.
 *
 * The lock is a git tag. A person creates it after reviewing the contract, and
 * from then on every protected path must be identical to the tag. Changing the
 * contract means a person edits it, creates a new tag and updates
 * `protected.json` in the same commit.
 *
 * The lists live in `protected.json` so that the guard hook, which runs
 * before every tool call of an agent, reads the same ones.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { exec, git } from "./lib.js";

interface ProtectedConfig {
  tag: string;
  protected: string[];
  runnerOwned: string[];
}

const config = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "protected.json"), "utf8"),
) as ProtectedConfig;

export const CONTRACT_TAG = config.tag;

/** Must be identical to the tag. Directories cover everything under them. */
export const PROTECTED_PATHS: readonly string[] = config.protected;

/** Written by the runner between sessions. An agent session must not touch them. */
export const RUNNER_OWNED_PATHS: readonly string[] = config.runnerOwned;

export async function tagExists(tag: string = CONTRACT_TAG): Promise<boolean> {
  const result = await exec("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]);
  return result.code === 0;
}

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/**
 * Paths among `paths` that differ between a commit and the working tree:
 * modified, deleted, staged, or new and untracked.
 */
export async function changedSince(ref: string, paths: readonly string[]): Promise<string[]> {
  const tracked = lines(await git("diff", "--name-only", ref, "--", ...paths));
  const untracked = lines(await git("ls-files", "--others", "--exclude-standard", "--", ...paths));
  return [...new Set([...tracked, ...untracked])].sort();
}

/** Protected paths that no longer match the contract tag. */
export function contractViolations(): Promise<string[]> {
  return changedSince(CONTRACT_TAG, PROTECTED_PATHS);
}
