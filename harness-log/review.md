## Cache replacement can lose a paid response

**BLOCKING**  
File: [src/core/cache.ts](<repo>/src/core/cache.ts:47)  
Violates: `SPEC.md` sections 8 and 9 (“a paid request is sent once”; a crash/resume must not pay again).

`put()` deletes the existing cache entry before renaming the staged replacement. A crash between `rm(entryDir)` and `rename(staging, entryDir)` loses the newly paid response. This is especially reachable for `--fresh`, which deliberately replaces an existing entry; resuming then misses the cache and repeats the paid call.

Use an atomic, recoverable cache update (for example, versioned entries plus an atomic pointer/journal) so either the old valid entry or the new valid entry remains after interruption.

## Video submission may be repeated after provider acceptance

**BLOCKING**  
File: [src/providers/openrouter/gateway.ts](<repo>/src/providers/openrouter/gateway.ts:374), [src/core/run-context.ts](<repo>/src/core/run-context.ts:226)  
Violates: `SPEC.md` section 8, “A paid request is sent once.”

A connection/request timeout from `videoGeneration.generate()` is mapped to `ProviderError("transport")`. The pipeline’s generic transport retry then calls `generateVideo()` again, resubmitting the generation. The first request may already have created and charged for a job, but its job ID was never persisted or reconciled.

Use an idempotency key supported by the provider, or treat an ambiguous submission failure as a non-retriable timeout unless the original job can be recovered and polled.

## Cost estimates are acknowledged placeholders, not catalog prices

**BLOCKING**  
File: [src/providers/openrouter/gateway.ts](<repo>/src/providers/openrouter/gateway.ts:60)  
Violates: `SPEC.md` section 10 and section 11 V6.

All fallback estimates are fixed “rough prices,” explicitly awaiting a live spike. TTS always reports `costUsd: null`, and other adapters only use a response usage field whose availability is unverified. Consequently the cost cap and manifest can report guessed amounts rather than API cost or catalog-derived estimates.

Complete V6: verify each response’s usage field and replace constants with catalog-derived, request-specific estimates before live use.

## Not verified

- Live OpenRouter request/response compatibility for audio-driven video, voice names, media input formats, word timestamps, polling, result retention, and signed-URL behavior requires an API key and live calls.
- Actual provider-reported cost fields and catalog pricing could not be validated offline.
- No fake-provider, test-model, or test-input special-casing was found. No route was found that transforms `Line.text` before the TTS request, and process launches use argument arrays.

VERDICT: CHANGES_REQUESTED