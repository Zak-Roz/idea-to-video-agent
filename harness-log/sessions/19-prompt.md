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

# Owner's brief: the scene's own sound under the film (2026-12-10)

A person listened to the results and found the silent first shot wrong: a film
that opens in silence feels unfinished. Four ways to fill it were made by hand
from live output and listened to. The one chosen is in `SPEC.md` v0.7, section
4, "Scene sound"; search for "(v0.7)" for everything else. The contract types
changed, so the gate starts red at typecheck; AC-24 is new, and AC-04, AC-09,
AC-10, AC-14 and AC-18 have new cases.

What is yours:

1. The establishing clip is asked for with `sound: true`, unless the run says
   `--no-sound` (`RunRequest.sceneSound`, `--no-sound` on the command line).
2. The bed: SPEC section 4 says exactly what it is made of, how loud, and how
   it fades. The level is taken from the steadiest stretch, not from the whole
   clip: one loud event must not make the rest inaudible. Find the steadiest
   stretch by measuring, with ffmpeg; the fakes put an event in the sound so
   that a wrong choice shows. Write it to `sound/bed.wav` and list it with the
   run's media.
3. The check before the bed is used, and the soft gate `sound.no_speech`. It
   reuses the two-of-three rule you already have, with nothing as the line.
4. Sound notes: SPEC section 7.1. They come off a recognizer's transcript and
   off its word timings, and never off the line. This matters with no bed too:
   a recognizer can write `[music]` for any film.
5. The second assembly attempt is now a film without the bed. Until now the
   second attempt rebuilt the same file, which could not change anything.
6. The loudness of the final file is set after the bed is mixed in.
7. The gateway: `generate_audio` follows `sound` for the establishing models.
   Add it to the unit tests of the request bodies.
8. The keyframe gate: the mouth question only warns (SPEC section 7.3).

Leave alone: music. It was tried and not chosen.

When you are done, update `agent-notes/PROGRESS.md` and
`agent-notes/DECISIONS.md` as usual, and say in `DECISIONS.md` how the
steadiest stretch is found.

## Where things stand

Written by the runner from `npm run verify`. This is session 19 of at most 12.

24 of 24 acceptance criteria are met.

Every criterion is met.
