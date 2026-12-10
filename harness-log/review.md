## Ambiguous synchronous requests are retried and can be billed twice

**BLOCKING**  
File: [src/providers/openrouter/gateway.ts](<repo>/src/providers/openrouter/gateway.ts:102), [src/core/run-context.ts](<repo>/src/core/run-context.ts:242)  
Contract: `SPEC.md` §8, “A paid request is sent once”; §10 cost control.

`toProviderError` maps an SDK request timeout or dropped connection to retryable `transport`. `RunContext.paid` then automatically retries it. This applies to LLM calls, transcription, and initial image-generation submissions (`generateObject` at line 382, `transcribe` at line 559, and `generateImage` at line 585). If OpenRouter accepted one of those requests but its reply was lost, the retry submits a second paid request.

Video submission and speech already distinguish “never sent” from ambiguous delivery and return `timeout` for the latter; the same protection is needed for these synchronous paid endpoints, or an idempotency/result-recovery mechanism must prevent resubmission.

## Standalone final QC makes uncapped, un-cached paid requests

**NOTE**  
File: [src/index.ts](<repo>/src/index.ts:22)  
Contract: `SPEC.md` §9–10.

The exported `runFinalQc` uses `directServices`, which invokes STT directly without the artifact cache, cost cap, cost events, or persistent retry state. This may be intentional for the standalone inspection API, but it means callers can incur paid recognizer calls outside the controls required of pipeline calls. If this API is intended for production use, it needs an explicit capped/cached execution context or documentation that it is diagnostic-only.

## Not verified

- Live OpenRouter request serialization through the SDK, especially the talking-model `prompt` field and SDK camel-case conversion.
- Actual `expires_at` formats, signed-link accessibility and redirect behavior across both talking models.
- Whether speech generation records are immediately available and whether reported costs match billing.
- Real provider error behavior for ambiguous LLM, image, and STT submissions; this is precisely where the blocking retry issue must be validated.
- No evidence of fake-provider/test-input special-casing, spoken-line rewriting, API-key persistence, or shell-string command execution was found in the reviewed source.

VERDICT: CHANGES_REQUESTED