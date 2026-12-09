## Provider SDK errors are misclassified

**BLOCKING**  
File: [src/providers/openrouter/gateway.ts](<repo>/src/providers/openrouter/gateway.ts:105)  
Violates: `src/contracts/providers.ts` (`ProviderError` kinds); SPEC.md §8.

All `HTTPClientError`s are mapped to `transport`. The SDK uses this base class for invalid client requests as well as connection/time-out failures, so rejected requests may be retried three times and treated as transient. Classify invalid-request errors as `rejected`; only connection/time-out failures should be `transport`. Raw download network errors should also become `ProviderError("transport")`.

## Failed-stage media is omitted from the manifest

**BLOCKING**  
File: [src/graph/pipeline.ts](<repo>/src/graph/pipeline.ts:138)  
Violates: SPEC.md §5: `Manifest.artifacts` lists every media file of the run.

Stage artifacts are added to graph state only when the stage returns successfully. If `keyframesStage`, `speechStage`, or `shotsStage` writes media and then exhausts retries, it throws before its `artifacts` result reaches state. The report therefore omits those files despite their existing in the run directory. Record artifacts as they are written, or recover them deterministically for the report.

## Not verified

- No live OpenRouter call was possible, so actual support for audio-driven video inputs, polling, voice names, word timestamps, signed-result behavior, and response cost fields remains unverified.
- The hard-coded cost estimates cannot be validated against current provider pricing without a live/catalog check.
- I found no fake-provider/test-input special-casing, no path that changes `Line.text` before TTS, and no shell-string execution path.

VERDICT: CHANGES_REQUESTED