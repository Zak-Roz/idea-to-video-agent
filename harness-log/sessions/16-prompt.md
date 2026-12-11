You are implementing the idea-to-video pipeline in this repository. You work
alone: nobody will answer a question during this session, so decide, write the
decision down and keep going.

## Read first

1. `AGENTS.md`: the rules of this repository. They are short and they are binding.
2. `SPEC.md`: what the pipeline must do.
3. `src/contracts/`: the types, schemas and limits you implement against, and
   `src/contracts/api.ts` in particular: the exact surface `src/index.ts` must export.
4. `agent-notes/PROGRESS.md`: what earlier sessions did and what they left for you.

## How a session is judged

A runner started you. When you stop, it runs `npm run verify` itself and
records how many acceptance criteria are met. Nothing you say about your own
work is used: only that result counts. The next session starts with a clean
context and knows only what is in git and in `agent-notes/`.

So, in this session:

- Pick the first unmet criterion below, unless another one unblocks several.
  Read its test file under `test/acceptance/` before writing code: the test is
  the precise meaning of the criterion.
- Make it pass without breaking one that already passes. Finish one criterion
  rather than starting three.
- Run `npm run verify` often. Run a single test file while iterating:
  `npx vitest run test/acceptance/<file>`.
- Commit after each criterion you turn green. Commit messages start with `agent: `.
- Before you stop, update `agent-notes/PROGRESS.md`: what is done, what is
  next, and what cost you time that the next session should not rediscover.

Stop when every criterion is met, or when you cannot make further progress in
this session. Stop at a clean point: verify run, work committed, notes updated.


## This session: answer the review

Every acceptance criterion is met. A reviewer from another vendor has now read
the implementation against `SPEC.md`; the review is below.

- For every finding marked BLOCKING, either fix it, or, if the finding is wrong,
  say why in `agent-notes/DECISIONS.md` with the section of `SPEC.md` that
  supports you. Do one or the other for each; do not skip any.
- Findings marked NOTE are yours to judge. Fix the cheap ones.
- A fix that needs a protected file changed is not yours to make: record it in
  `agent-notes/CONTRACT-ISSUES.md`.
- `npm run verify` must still pass when you stop. A fix that breaks a criterion
  is worse than the finding.


## The review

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

## From the owner of this repository

A person wrote the note below for this run. It ranks below `SPEC.md` and the
acceptance tests, and above your own preferences. It is work to do in
addition to the criteria, not instead of them.

# Owner's brief: the voice has to suit the character (2026-12-10)

A person watched the first live results. They are good, and in one of them a
man speaks in a woman's voice: his first two takes were rejected by the
truncation gate, and the third attempt took "the other voice", which was the
only other voice there was. `SPEC.md` is v0.6; search for "(v0.6)". The
contract types changed, so the gate starts red at typecheck, and AC-23 is new.

What changed in the contract:

- `ModelConfig.voices` is two voices of each kind, `female` and `male`.
- The script output has `character.voiceKind` in place of `character.voice`.
  The script model is told nothing about voice names; it says which kind of
  voice the character needs.
- `Script.character` in `script.json` has both: `voiceKind` as the model gave
  it, and `voice`, the first voice of that kind.

What is yours:

1. The script prompt: ask for the kind of voice that suits the character as
   described. No voice names in it.
2. The speech stage: within a set, two attempts in the first voice of the kind
   and one in the second; never the other kind.
3. `src/config/models.ts`: female `sarah`, `jessica`; male `george`, `brian`.
4. Preflight checks all four voices against the speech model's catalog entry.
   Update the unit test for the unknown voice accordingly.

Leave alone: everything about sound other than the voice. Whether the final
file gets music under it is being decided separately.

When you are done, update `agent-notes/PROGRESS.md` and
`agent-notes/DECISIONS.md` as usual.

## Where things stand

Written by the runner from `npm run verify`. This is session 16 of at most 12.

23 of 23 acceptance criteria are met.

Every criterion is met.
