import {
  ConnectionError,
  InvalidRequestError,
  RequestAbortedError,
  RequestTimeoutError,
  UnexpectedClientError,
} from "@openrouter/sdk/models/errors";
import { describe, expect, it } from "vitest";
import { LIMITS, ProviderError } from "../../src/contracts/index.js";
import { redactWith } from "../../src/core/run-context.js";
import { speechSpan } from "../../src/core/verbatim.js";
import { toProviderError } from "../../src/providers/openrouter/gateway.js";
import { newRunId, RUN_ID_PATTERN } from "../../src/run.js";
import { planEstablishingSec } from "../../src/stages/shots.js";

describe("planEstablishingSec", () => {
  it.each([0.8, 2, 5, 8, 15, 20, 23.7, 26])(
    "keeps a %f s padded take within the limits",
    (padded) => {
      const sec = planEstablishingSec(padded);
      expect(Number.isInteger(sec)).toBe(true);
      expect(sec).toBeGreaterThanOrEqual(LIMITS.establishingMinSec);
      expect(sec).toBeLessThanOrEqual(LIMITS.establishingMaxSec);
      expect(sec + padded).toBeGreaterThanOrEqual(LIMITS.finalMinSec);
      expect(sec + padded).toBeLessThanOrEqual(LIMITS.finalMaxSec);
    },
  );
});

describe("redactWith", () => {
  it("removes raw and JSON-escaped secrets", () => {
    const secret = 'sk-"quoted"';
    const text = `raw ${secret} json ${JSON.stringify(secret)}`;
    const out = redactWith([secret], text);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(JSON.stringify(secret).slice(1, -1));
  });

  it("ignores empty secrets", () => {
    expect(redactWith([""], "abc")).toBe("abc");
  });
});

describe("speechSpan", () => {
  it("spans every word of every transcript", () => {
    expect(
      speechSpan([
        { model: "a", text: "x y", words: [{ text: "x", startSec: 1, endSec: 2 }] },
        { model: "b", text: "y", words: [{ text: "y", startSec: 0.5, endSec: 3 }] },
      ]),
    ).toEqual({ startSec: 0.5, endSec: 3 });
    expect(speechSpan([{ model: "a", text: "", words: [] }])).toBeNull();
  });
});

describe("run ids", () => {
  it("are a timestamp and a short hash", () => {
    const id = newRunId(new Date("2026-12-08T11:30:00Z"));
    expect(id).toMatch(RUN_ID_PATTERN);
    expect(id.startsWith("20261208-113000-")).toBe(true);
  });
});

describe("toProviderError", () => {
  it("leaves provider errors and crashes alone", () => {
    const provider = new ProviderError("rejected", "no");
    expect(toProviderError(provider)).toBe(provider);
    const crash = new Error("boom");
    expect(toProviderError(crash)).toBe(crash);
  });

  const kindOf = (error: unknown) => (toProviderError(error) as ProviderError).kind;

  it("treats a failed connection or a timed-out request as transport", () => {
    expect(kindOf(new ConnectionError("down"))).toBe("transport");
    expect(kindOf(new RequestTimeoutError("slow"))).toBe("transport");
  });

  it("treats other client errors as refusals, so they are not retried", () => {
    expect(kindOf(new InvalidRequestError("bad input"))).toBe("rejected");
    expect(kindOf(new RequestAbortedError("aborted"))).toBe("rejected");
    expect(kindOf(new UnexpectedClientError("odd"))).toBe("rejected");
  });
});
