/**
 * Content-addressed artifact cache (SPEC.md, section 9). An entry holds the
 * JSON part of a provider response and at most one binary blob.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256, stableJson } from "./hash.js";

export interface CacheEntry {
  json: unknown;
  blob?: Uint8Array;
}

/** Restricts a read to entries written by one run (a fresh run, SPEC.md section 9). */
export interface CacheReadOptions {
  onlyWrittenBy?: string;
}

const CACHE_FORMAT = 1;

export class ArtifactCache {
  constructor(private readonly dir: string) {}

  static key(parts: unknown): string {
    return sha256(stableJson({ format: CACHE_FORMAT, parts }));
  }

  async get(key: string, options: CacheReadOptions = {}): Promise<CacheEntry | null> {
    const entryDir = join(this.dir, key);
    let meta: { json: unknown; hasBlob: boolean; writer?: string };
    try {
      meta = JSON.parse(await readFile(join(entryDir, "entry.json"), "utf8")) as typeof meta;
    } catch {
      return null;
    }
    if (options.onlyWrittenBy !== undefined && meta.writer !== options.onlyWrittenBy) return null;
    if (!meta.hasBlob) return { json: meta.json };
    try {
      return { json: meta.json, blob: new Uint8Array(await readFile(join(entryDir, "blob"))) };
    } catch {
      return null;
    }
  }

  /** Writes an entry, replacing any older one; `writer` is the run id that paid for it. */
  async put(key: string, entry: CacheEntry, writer: string): Promise<void> {
    const entryDir = join(this.dir, key);
    const staging = join(this.dir, `.staging-${key}-${randomBytes(4).toString("hex")}`);
    await mkdir(staging, { recursive: true });
    if (entry.blob !== undefined) await writeFile(join(staging, "blob"), entry.blob);
    await writeFile(
      join(staging, "entry.json"),
      JSON.stringify({ json: entry.json, hasBlob: entry.blob !== undefined, writer }),
    );
    await rm(entryDir, { recursive: true, force: true });
    await rename(staging, entryDir);
  }
}
