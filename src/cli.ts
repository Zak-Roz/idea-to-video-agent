/**
 * The command line (SPEC.md, section 3). The only module that reads the
 * environment.
 *
 *   npm run generate -- "<idea>" [--max-cost <usd>] [--quality draft|final] [--fresh] [--no-sound]
 *   npm run generate -- --resume <runId> [--max-cost <usd>]
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_MODELS } from "./config/models.js";
import { EXIT } from "./contracts/index.js";
import { createOpenRouterGateway } from "./providers/openrouter/gateway.js";
import { runPipeline } from "./run.js";

const KEY_VARIABLE = "OPENROUTER_API_KEY";
const USAGE =
  'Usage: npm run generate -- "<idea>" [--max-cost <usd>] [--quality draft|final] [--fresh] [--no-sound]\n' +
  "       npm run generate -- --resume <runId> [--max-cost <usd>]";

function fail(message: string): never {
  process.stderr.write(`${message}\n${USAGE}\n`);
  process.exit(EXIT.invalid);
}

async function main(): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        resume: { type: "string" },
        "max-cost": { type: "string" },
        quality: { type: "string" },
        fresh: { type: "boolean" },
        "no-sound": { type: "boolean" },
      },
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const resume = typeof values.resume === "string" ? values.resume : undefined;
  if (resume !== undefined && positionals.length > 0) {
    fail("--resume takes no idea: the run already has one.");
  }
  const fresh = values.fresh === true;
  if (resume !== undefined && fresh) {
    fail("--fresh starts a new run and cannot be combined with --resume.");
  }
  const noSound = values["no-sound"] === true;
  if (resume !== undefined && noSound) {
    fail("--no-sound is for a new run; a resumed run keeps the sound it was started with.");
  }
  if (resume === undefined && positionals.length !== 1) {
    fail("Give the idea as one quoted argument.");
  }

  let maxCostUsd: number | undefined;
  if (typeof values["max-cost"] === "string") {
    maxCostUsd = Number(values["max-cost"]);
    if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0) fail("--max-cost must be a number of USD.");
  }
  const quality = values.quality;
  if (quality !== undefined && quality !== "draft" && quality !== "final") {
    fail("--quality must be draft or final.");
  }

  const apiKey = process.env[KEY_VARIABLE];
  if (apiKey === undefined || apiKey.trim() === "") {
    process.stderr.write(
      `The API key is missing: set ${KEY_VARIABLE} in the environment or .env.\n`,
    );
    return EXIT.invalid;
  }

  const result = await runPipeline(
    {
      ...(resume === undefined ? { idea: positionals[0] ?? "" } : { resumeRunId: resume }),
      ...(maxCostUsd === undefined ? {} : { maxCostUsd }),
      ...(quality === undefined ? {} : { quality }),
      ...(fresh ? { fresh } : {}),
      ...(noSound ? { sceneSound: false } : {}),
    },
    {
      gateway: createOpenRouterGateway({ apiKey, keyVariable: KEY_VARIABLE }),
      models: DEFAULT_MODELS,
      runsDir: resolve(process.env.IDEA_TO_VIDEO_RUNS_DIR ?? "runs"),
      cacheDir: resolve(process.env.IDEA_TO_VIDEO_CACHE_DIR ?? ".cache/artifacts"),
      secrets: [apiKey],
    },
  );
  const out = result.exitCode === EXIT.ok ? process.stdout : process.stderr;
  out.write(`${result.message}\n`);
  return result.exitCode;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    // A crash: the run can be continued with --resume. The key never reaches the output.
    const key = process.env[KEY_VARIABLE] ?? "";
    const text = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Crashed: ${key === "" ? text : text.split(key).join("[redacted]")}\n`);
    process.stderr.write("Continue with: npm run generate -- --resume <runId> (see runs/)\n");
    process.exit(EXIT.gateFailed);
  },
);
