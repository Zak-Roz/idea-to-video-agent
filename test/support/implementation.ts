/**
 * The only door from the acceptance tests into the implementation.
 *
 * The module is loaded at run time, by path, so that the tests type-check and
 * fail one by one with a clear message while `src/index.ts` does not exist.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Implementation } from "../../src/contracts/index.js";

export const REPO_ROOT = resolve(import.meta.dirname, "../..");
const ENTRY = resolve(REPO_ROOT, "src/index.ts");

const REQUIRED: readonly (keyof Implementation)[] = [
  "parseIdea",
  "lintPronunciation",
  "normalizeTranscript",
  "compareVerbatim",
  "runFinalQc",
  "runPipeline",
];

async function load(): Promise<Implementation> {
  if (!existsSync(ENTRY)) {
    throw new Error(
      `Not implemented: src/index.ts does not exist. It must export ${REQUIRED.join(", ")} ` +
        "as described in src/contracts/api.ts.",
    );
  }
  const module = (await import(pathToFileURL(ENTRY).href)) as Record<string, unknown>;
  for (const name of REQUIRED) {
    if (typeof module[name] !== "function") {
      throw new Error(`Not implemented: src/index.ts does not export a function named ${name}.`);
    }
  }
  return module as unknown as Implementation;
}

let cached: Promise<Implementation> | undefined;

export function loadImplementation(): Promise<Implementation> {
  cached ??= load();
  return cached;
}
