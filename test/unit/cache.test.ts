/**
 * Replacing a cache entry never leaves it missing (SPEC.md, sections 8 and 9):
 * a paid response that was written survives an interrupted replacement.
 */
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ArtifactCache } from "../../src/core/cache.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "itv-cache-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("artifact cache", () => {
  it("replaces an entry and removes the old blob", async () => {
    const cache = new ArtifactCache(dir);
    await cache.put("k", { json: { take: 1 }, blob: new Uint8Array([1]) }, "run-a");
    await cache.put("k", { json: { take: 2 }, blob: new Uint8Array([2, 2]) }, "run-b");

    const entry = await cache.get("k");
    expect(entry?.json).toEqual({ take: 2 });
    expect([...(entry?.blob ?? [])]).toEqual([2, 2]);
    const files = (await readdir(join(dir, "k"))).filter((f) => f.startsWith("blob"));
    expect(files).toHaveLength(1);
    expect(await cache.get("k", { onlyWrittenBy: "run-a" })).toBeNull();
  });

  it("still reads the old entry when a replacement stopped before its switch", async () => {
    const cache = new ArtifactCache(dir);
    await cache.put("k", { json: { take: 1 }, blob: new Uint8Array([1]) }, "run-a");
    // What a crash halfway through a replacement leaves: a new blob and a
    // staged entry file, but the old entry.json still in place.
    await writeFile(join(dir, "k", "blob-deadbeef"), new Uint8Array([9]));
    await writeFile(join(dir, "k", "entry.json.deadbeef.tmp"), "{");

    const entry = await cache.get("k");
    expect(entry?.json).toEqual({ take: 1 });
    expect([...(entry?.blob ?? [])]).toEqual([1]);

    await cache.put("k", { json: { take: 2 } }, "run-b");
    expect(await cache.get("k")).toEqual({ json: { take: 2 } });
  });

  it("reads entries written in the earlier layout", async () => {
    await mkdir(join(dir, "k"));
    await writeFile(join(dir, "k", "blob"), new Uint8Array([7]));
    await writeFile(
      join(dir, "k", "entry.json"),
      JSON.stringify({ json: { old: true }, hasBlob: true, writer: "run-a" }),
    );
    const entry = await new ArtifactCache(dir).get("k");
    expect(entry?.json).toEqual({ old: true });
    expect([...(entry?.blob ?? [])]).toEqual([7]);
  });
});
