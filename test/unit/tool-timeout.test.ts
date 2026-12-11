/** Tools have a time limit (SPEC.md, section 8). */
import { describe, expect, it } from "vitest";
import { ProviderError } from "../../src/contracts/index.js";
import { runProcess, ToolTimeout } from "../../src/core/media.js";

describe("runProcess time limit", () => {
  it("kills a process that never exits and names the tool and the limit", async () => {
    const started = Date.now();
    const failure = await runProcess(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      300,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ToolTimeout);
    // An ordinary error, so the run stops as a crash and not as a failed gate.
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ProviderError);
    expect((failure as Error).message).toMatch(/^node.* 0\.3 s/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("leaves a process that finishes in time alone", async () => {
    const result = await runProcess(process.execPath, ["-e", "process.stdout.write('ok')"], 5000);
    expect(result.code).toBe(0);
    expect(result.stdout.toString()).toBe("ok");
  });
});
