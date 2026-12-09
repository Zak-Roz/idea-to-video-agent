import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/support/setup.ts"],
    pool: "forks",
    // Full pipeline runs render real media with ffmpeg.
    testTimeout: 240_000,
    hookTimeout: 60_000,
  },
});
