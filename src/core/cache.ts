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
    const meta = await readMeta(entryDir);
    if (meta === null) return null;
    if (options.onlyWrittenBy !== undefined && meta.writer !== options.onlyWrittenBy) return null;
    if (!meta.hasBlob) return { json: meta.json };
    try {
      return {
        json: meta.json,
        blob: new Uint8Array(await readFile(join(entryDir, blobName(meta)))),
      };
    } catch {
      return null;
    }
  }

  /**
   * Writes an entry, replacing any older one; `writer` is the run id that paid
   * for it. The blob goes to a new file first, then `entry.json`, which names
   * it, is replaced by an atomic rename. Interrupted at any point, the entry
   * reads as either the old one or the new one, never as missing. The old blob
   * is removed only after the switch.
   */
  async put(key: string, entry: CacheEntry, writer: string): Promise<void> {
    const entryDir = join(this.dir, key);
    await mkdir(entryDir, { recursive: true });
    const previous = await readMeta(entryDir);
    const tag = randomBytes(4).toString("hex");
    const blob = entry.blob === undefined ? undefined : `blob-${tag}`;
    if (entry.blob !== undefined && blob !== undefined) {
      await writeFile(join(entryDir, blob), entry.blob);
    }
    const meta: EntryMeta = {
      json: entry.json,
      hasBlob: blob !== undefined,
      writer,
      ...(blob === undefined ? {} : { blobFile: blob }),
    };
    const staged = join(entryDir, `entry.json.${tag}.tmp`);
    await writeFile(staged, JSON.stringify(meta));
    await rename(staged, join(entryDir, "entry.json"));
    if (previous?.hasBlob === true && blobName(previous) !== blob) {
      await rm(join(entryDir, blobName(previous)), { force: true });
    }
  }
}

interface EntryMeta {
  json: unknown;
  hasBlob: boolean;
  writer?: string;
  /** File name of the blob; entries written before it existed use `blob`. */
  blobFile?: string;
}

function blobName(meta: EntryMeta): string {
  return meta.blobFile ?? "blob";
}

async function readMeta(entryDir: string): Promise<EntryMeta | null> {
  try {
    return JSON.parse(await readFile(join(entryDir, "entry.json"), "utf8")) as EntryMeta;
  } catch {
    return null;
  }
}
