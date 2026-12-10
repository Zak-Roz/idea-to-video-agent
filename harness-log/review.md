## Input sentence limit is not enforced — BLOCKING

File: `src/core/text.ts:31`  
Violates: SPEC.md §2, R1 (“Input is an idea of 1 to 3 sentences”).

`parseIdea` checks emptiness, length, script, and quoted-line rules, but accepts any number of sentences. An idea containing four or more sentences proceeds into paid stages.

Expected: reject ideas outside the 1–3 sentence range as invalid input (exit 2) before provider calls.

## Ambiguous speech submissions can be charged repeatedly — BLOCKING

File: `src/providers/openrouter/gateway.ts:423-442`; retried by `src/core/services.ts:45-63`  
Violates: SPEC.md §8 (“A paid request is sent once”) and §10 cost control.

A network failure while `POST /audio/speech` is in flight is always converted to `ProviderError("transport")`. The generic transport-retry loop then submits the same TTS request again. A dropped connection or request timeout does not establish that the provider did *not* accept and bill the first request, so this can create multiple paid takes while recording only the eventual successful response.

Expected: treat ambiguous speech-submission failures as a non-retriable `timeout` (as `submitOnce` does for video), and only retry failures that prove the request never reached OpenRouter.

## Not verified

Live calls were not made, so I could not verify actual acceptance of the assumed talking-model `prompt` field, the documented-but-inferred `expires_at` variants, availability timing of speech generation-cost records, final signed-link accessibility, or real provider billing against catalog estimates. I also could not establish a contract-required timeout bound for the plain-fetch speech request and downloads; they have no explicit abort timeout in this implementation.

VERDICT: CHANGES_REQUESTED