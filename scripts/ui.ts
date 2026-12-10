/**
 * The console: a local page for making a video and for looking at what a run
 * left behind, in a browser instead of a terminal.
 *
 *   npm run ui            then open http://127.0.0.1:4173
 *   PORT=5000 npm run ui
 *
 * Like the live evaluation, it knows the pipeline only through its contract:
 * it starts the real command and reads the files a run writes (`manifest.json`,
 * `events.jsonl` and the media). It imports nothing from the implementation,
 * so it keeps working when the implementation changes. Owner tooling.
 *
 * It listens on 127.0.0.1 only, and a request that could spend money has to
 * come from its own page: a web site open in another tab cannot start a run.
 * The API key never reaches the browser.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const UI_DIR = join(ROOT, "ui");
const RUNS_DIR = resolve(ROOT, process.env.IDEA_TO_VIDEO_RUNS_DIR ?? "runs");
const SAMPLES_DIR = join(ROOT, "samples");
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT ?? 4173);

const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
const SAMPLE_ID = /^sample-([a-z0-9][a-z0-9-]*)$/;
const MAX_BODY_BYTES = 64 * 1024;

const STATIC: Record<string, string> = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/styles.css": "styles.css",
};
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
};
const MEDIA = new Set([".mp4", ".png", ".jpg", ".jpeg", ".wav", ".mp3"]);

type Json = Record<string, unknown>;

interface Job {
  kind: "new" | "resume";
  child: ChildProcess;
  startedAt: number;
  /** Run directories that existed before the command started. */
  before: Set<string>;
  runId: string | null;
  exitCode: number | null;
  output: string;
}

/** One run at a time: the page is for one person at one desk. */
let job: Job | null = null;

function redact(text: string): string {
  const key = process.env.OPENROUTER_API_KEY ?? "";
  return (key === "" ? text : text.split(key).join("<key>"))
    .replace(/sk-or-[A-Za-z0-9-]+/g, "<key>")
    .split(ROOT)
    .join("<repo>");
}

async function readJson(path: string): Promise<Json | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Json;
  } catch {
    return null;
  }
}

async function readLines(path: string): Promise<Json[]> {
  try {
    return (await readFile(path, "utf8"))
      .split("\n")
      .filter((line) => line.trim() !== "")
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Json];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

async function directories(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** The directory of a run or of a committed sample run, or null for anything else. */
function runDirOf(id: string): string | null {
  if (RUN_ID.test(id)) return join(RUNS_DIR, id);
  const sample = SAMPLE_ID.exec(id);
  return sample?.[1] === undefined ? null : join(SAMPLES_DIR, sample[1]);
}

function isActive(id: string): boolean {
  return job !== null && job.exitCode === null && job.runId === id;
}

/** A row of the list of runs: enough to recognise a run without opening it. */
async function summary(id: string): Promise<Json | null> {
  const dir = runDirOf(id);
  if (dir === null) return null;
  const input = await readJson(join(dir, "input.json"));
  if (input === null) return null;
  const manifest = await readJson(join(dir, "manifest.json"));
  const line = (manifest?.line ?? (await readJson(join(dir, "line.json")))) as Json | null;
  const active = isActive(id);
  let status = typeof manifest?.status === "string" ? manifest.status : "interrupted";
  if (active) status = "running";
  const cost = (manifest?.cost as Json | undefined)?.totalUsd;
  const final = manifest?.final as Json | undefined;
  return {
    id,
    sample: SAMPLE_ID.test(id),
    idea: input.idea ?? "",
    line: line?.text ?? null,
    lineSource: line?.source ?? null,
    status,
    costUsd: typeof cost === "number" ? cost : null,
    durationSec: typeof final?.durationSec === "number" ? final.durationSec : null,
    hasVideo: existsSync(join(dir, "final.mp4")),
    thumb:
      ["keyframes/dialogue-1.jpeg", "keyframes/dialogue-1.png"].find((path) =>
        existsSync(join(dir, path)),
      ) ?? null,
    startedAt: RUN_ID.test(id)
      ? `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}Z`
      : null,
  };
}

async function listRuns(): Promise<Json[]> {
  const ids = [
    ...(await directories(RUNS_DIR))
      .filter((name) => RUN_ID.test(name))
      .sort()
      .reverse(),
    ...(await directories(SAMPLES_DIR)).sort().map((name) => `sample-${name}`),
  ];
  const rows = await Promise.all(ids.map((id) => summary(id)));
  return rows.filter((row): row is Json => row !== null);
}

async function mediaFiles(dir: string, sub: string): Promise<string[]> {
  try {
    return (await readdir(join(dir, sub)))
      .filter((name) => MEDIA.has(extname(name).toLowerCase()))
      .sort()
      .map((name) => `${sub}/${name}`);
  } catch {
    return [];
  }
}

/** Everything the page shows about one run. Events are sent from `after` on. */
async function runDetail(id: string, after: number): Promise<Json | null> {
  const dir = runDirOf(id);
  const head = await summary(id);
  if (dir === null || head === null) return null;
  const events = await readLines(join(dir, "events.jsonl"));
  const files = (
    await Promise.all(["keyframes", "clips", "speech", "sound"].map((sub) => mediaFiles(dir, sub)))
  ).flat();
  return {
    ...head,
    input: await readJson(join(dir, "input.json")),
    manifest: await readJson(join(dir, "manifest.json")),
    script: await readJson(join(dir, "script.json")),
    timeline: await readJson(join(dir, "timeline.json")),
    files,
    eventCount: events.length,
    events: events.slice(after),
  };
}

function markdownRows(text: string, startsWith: string): string[][] {
  return text
    .split("\n")
    .filter((line) => line.startsWith(startsWith))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

/** What the runner and the gate recorded, and the latest live evaluation. */
async function harness(): Promise<Json> {
  const status = await readFile(join(ROOT, "harness-log/STATUS.md"), "utf8").catch(() => "");
  const criteria = markdownRows(status, "| AC-").map((cells) => ({
    name: cells[0] ?? "",
    ok: cells[1] === "pass",
  }));
  const sessions = await readLines(join(ROOT, "harness-log/log.jsonl"));
  const tag = (await readJson(join(ROOT, "harness/protected.json")))?.tag ?? null;
  const results = (await readdir(join(ROOT, "evals/results")).catch(() => []))
    .filter((name) => name.endsWith(".json"))
    .sort();
  const latest = results.at(-1);
  const evaluation =
    latest === undefined ? null : await readJson(join(ROOT, "evals/results", latest));
  return {
    contractTag: tag,
    criteria,
    sessions: sessions.map((row) => ({
      session: row.session,
      kind: row.kind,
      startedAt: row.startedAt,
      minutes: row.minutes,
      result: row.discarded ? `discarded: ${String(row.discarded)}` : row.result,
      turns: row.turns,
      criteriaBefore: row.criteriaBefore,
      criteriaAfter: row.criteriaAfter,
      criteriaTotal: row.criteriaTotal,
      commits: Array.isArray(row.commits) ? row.commits.length : 0,
    })),
    evaluation: evaluation === null ? null : { file: `evals/results/${latest}`, ...evaluation },
  };
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(text);
}

async function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
): Promise<void> {
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error("not a file");
    size = info.size;
  } catch {
    send(response, 404, { error: "Not found." });
    return;
  }
  const type = TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string | number> = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  };
  // A video player asks for a part of the file to seek in it.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
  if (range !== null && (range[1] !== "" || range[2] !== "")) {
    const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
    const end =
      range[1] === "" || range[2] === "" ? size - 1 : Math.min(size - 1, Number(range[2]));
    if (start > end || start >= size) {
      response.writeHead(416, { "content-range": `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, {
      ...headers,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": end - start + 1,
    });
    createReadStream(path, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, "content-length": size });
  createReadStream(path).pipe(response);
}

async function body(request: IncomingMessage): Promise<Json> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += (chunk as Buffer).length;
    if (bytes > MAX_BODY_BYTES) throw new Error("The request is too large.");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json;
}

/**
 * A request that can spend money must come from this page. A page on another
 * site cannot set this header without the browser asking first, and the
 * server never answers that question with a yes.
 */
function fromOwnPage(request: IncomingMessage): boolean {
  const host = request.headers.host ?? "";
  const local = host === `${HOST}:${PORT}` || host === `localhost:${PORT}`;
  const origin = request.headers.origin;
  const sameOrigin = origin === undefined || origin === `http://${host}`;
  return local && sameOrigin && request.headers["x-idea-to-video"] === "console";
}

function start(kind: Job["kind"], args: string[], runId: string | null): Job {
  const child = spawn(
    process.execPath,
    ["--env-file-if-exists=.env", "--import", "tsx", "src/cli.ts", ...args],
    { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const started: Job = {
    kind,
    child,
    startedAt: Date.now(),
    before: new Set(),
    runId,
    exitCode: null,
    output: "",
  };
  const collect = (chunk: Buffer): void => {
    started.output = (started.output + chunk.toString("utf8")).slice(-6000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  child.on("error", (error) => {
    started.output += `\n${String(error)}`;
    started.exitCode = -1;
  });
  child.on("close", (code) => {
    started.exitCode = code ?? -1;
  });
  return started;
}

/** The run a new command made: the directory that was not there before. */
async function findRunId(current: Job): Promise<void> {
  if (current.runId !== null) return;
  const made = (await directories(RUNS_DIR))
    .filter((name) => RUN_ID.test(name) && !current.before.has(name))
    .sort();
  current.runId = made.at(-1) ?? null;
}

async function jobState(): Promise<Json | null> {
  if (job === null) return null;
  await findRunId(job);
  return {
    kind: job.kind,
    active: job.exitCode === null,
    runId: job.runId,
    exitCode: job.exitCode,
    startedAt: new Date(job.startedAt).toISOString(),
    output: redact(job.output),
  };
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const path = url.pathname;
  const method = request.method ?? "GET";

  if (method === "GET" && path === "/api/state") {
    send(response, 200, {
      keyPresent: (process.env.OPENROUTER_API_KEY ?? "") !== "",
      implementation: existsSync(join(ROOT, "src/cli.ts")),
      job: await jobState(),
    });
    return;
  }
  if (method === "GET" && path === "/api/runs") {
    send(response, 200, { runs: await listRuns() });
    return;
  }
  if (method === "GET" && path === "/api/harness") {
    send(response, 200, await harness());
    return;
  }
  const run = /^\/api\/runs\/([a-z0-9-]+)$/.exec(path);
  if (method === "GET" && run?.[1] !== undefined) {
    const after = number(url.searchParams.get("after"), 0, 0, Number.MAX_SAFE_INTEGER);
    const detail = await runDetail(run[1], Math.floor(after));
    if (detail === null) send(response, 404, { error: "There is no such run." });
    else send(response, 200, detail);
    return;
  }

  if (method !== "POST") {
    send(response, 404, { error: "Not found." });
    return;
  }
  if (!fromOwnPage(request)) {
    send(response, 403, { error: "This request did not come from the console page." });
    return;
  }
  if (path === "/api/job/stop") {
    if (job !== null && job.exitCode === null) job.child.kill("SIGTERM");
    send(response, 200, { stopped: true });
    return;
  }
  if (job !== null && job.exitCode === null) {
    send(response, 409, { error: "A run is in progress. Wait for it to end, or stop it." });
    return;
  }
  const input = await body(request);
  const cap = number(input.maxCostUsd, 1.5, 0, 20).toFixed(2);

  if (path === "/api/runs") {
    const idea = typeof input.idea === "string" ? input.idea.trim() : "";
    if (idea === "") {
      send(response, 400, { error: "Write an idea first: one to three sentences." });
      return;
    }
    // The idea is one element of the argument array: no shell ever reads it.
    const args = [
      idea,
      "--max-cost",
      cap,
      "--quality",
      input.quality === "final" ? "final" : "draft",
    ];
    if (input.fresh === true) args.push("--fresh");
    if (input.sound === false) args.push("--no-sound");
    const before = new Set(await directories(RUNS_DIR));
    job = start("new", args, null);
    job.before = before;
    send(response, 202, { started: true });
    return;
  }
  const resume = /^\/api\/runs\/(\d{8}-\d{6}-[0-9a-f]{6})\/resume$/.exec(path);
  if (resume?.[1] !== undefined) {
    if (!existsSync(join(RUNS_DIR, resume[1], "input.json"))) {
      send(response, 404, { error: "There is no such run." });
      return;
    }
    const args = ["--resume", resume[1]];
    if (input.maxCostUsd !== undefined) args.push("--max-cost", cap);
    job = start("resume", args, resume[1]);
    send(response, 202, { started: true });
    return;
  }
  send(response, 404, { error: "Not found." });
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${HOST}:${PORT}`);
  const handle = async (): Promise<void> => {
    if (url.pathname.startsWith("/api/")) {
      await api(request, response, url);
      return;
    }
    const page = STATIC[url.pathname];
    if (page !== undefined) {
      await sendFile(request, response, join(UI_DIR, page));
      return;
    }
    const media = /^\/media\/([a-z0-9-]+)\/(.+)$/.exec(decodeURIComponent(url.pathname));
    const dir = media?.[1] === undefined ? null : runDirOf(media[1]);
    if (dir !== null && media?.[2] !== undefined) {
      // Only media, and only from inside that run's directory.
      const path = resolve(dir, media[2]);
      if (path.startsWith(dir + sep) && MEDIA.has(extname(path).toLowerCase())) {
        await sendFile(request, response, path);
        return;
      }
    }
    send(response, 404, { error: "Not found." });
  };
  handle().catch((error: unknown) => {
    if (!response.headersSent) {
      send(response, 500, {
        error: redact(error instanceof Error ? error.message : String(error)),
      });
    } else {
      response.end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Console: http://${HOST}:${PORT}`);
  if ((process.env.OPENROUTER_API_KEY ?? "") === "") {
    console.log(
      "No OPENROUTER_API_KEY: samples and past runs can be viewed, new runs cannot start.",
    );
  }
});
