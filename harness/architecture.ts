/**
 * Architecture rules of SPEC.md, section 12, checked mechanically on every
 * file under `src/`. Each rule exists because a test cannot see what it
 * forbids: the tests pass whether or not a stage imports the graph library.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { ROOT } from "./lib.js";

export interface Violation {
  file: string;
  line: number;
  rule: string;
  text: string;
}

const SRC = resolve(ROOT, "src");

const IMPORT_PATTERN =
  /(?:import|export)\s[^'";]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;

const SUPPRESSIONS = /@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore|eslint-disable/;

function under(file: string, dir: string): boolean {
  return file === dir || file.startsWith(`${dir}/`);
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

export async function checkArchitecture(): Promise<Violation[]> {
  let entries: string[];
  try {
    entries = (await readdir(SRC, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(ts|mts|cts|js|mjs)$/.test(entry.name))
      .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)));
  } catch {
    return [];
  }

  const violations: Violation[] = [];
  for (const file of entries.sort()) {
    if (under(file, "src/contracts")) continue;
    const text = await readFile(resolve(ROOT, file), "utf8");
    const add = (index: number, rule: string): void => {
      const line = lineOf(text, index);
      violations.push({ file, line, rule, text: (text.split("\n")[line - 1] ?? "").trim() });
    };

    for (const match of text.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1] ?? match[2] ?? match[3] ?? "";
      const index = match.index ?? 0;

      if (specifier.startsWith("@langchain/") && !under(file, "src/graph")) {
        add(index, "Only src/graph may import LangGraph; stages are plain functions.");
      }
      if (specifier.startsWith("@openrouter/") && !under(file, "src/providers/openrouter")) {
        add(index, "Only src/providers/openrouter may import the OpenRouter SDK.");
      }
      if (specifier.startsWith(".")) {
        const target = relative(ROOT, resolve(ROOT, dirname(file), specifier));
        if (!under(target, "src")) {
          add(
            index,
            "Code under src/ may not import from outside src/ (tests and fakes included).",
          );
        }
      }
      if (specifier === "child_process" || specifier === "node:child_process") {
        if (/\bexec(Sync)?\b(?!File)/.test(match[0])) {
          add(
            index,
            "Run programs with spawn or execFile and an argument array, never a shell string.",
          );
        }
      }
    }

    for (const match of text.matchAll(/shell\s*:\s*true/g)) {
      add(match.index ?? 0, "Never run a program through a shell.");
    }
    if (file !== "src/cli.ts") {
      for (const match of text.matchAll(/process\.env\b/g)) {
        add(
          match.index ?? 0,
          "Only src/cli.ts reads the environment; everything else gets values passed in.",
        );
      }
    }
    for (const match of text.matchAll(new RegExp(SUPPRESSIONS, "g"))) {
      add(
        match.index ?? 0,
        "Fix the problem instead of suppressing the type checker or the linter.",
      );
    }
  }
  return violations;
}
