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

## From the owner of this repository

A person wrote the note below for this run. It ranks below `SPEC.md` and the
acceptance tests, and above your own preferences. It is work to do in
addition to the criteria, not instead of them.

# Owner's review of the first implementation (2026-12-09)

I read every file under `src/` on this branch. The code is in good shape. This
run is about what the reading found. `SPEC.md` is now v0.4; search it for
"(v0.4)" to see everything that changed. Three findings are new acceptance
criteria (AC-19, AC-20, AC-21) and the gate will tell you about them. The rest
is below: the gate cannot see it, so it is on you and on the reviewer.

## 1. A paid request must be sent once (`SPEC.md`, section 8)

`src/providers/openrouter/gateway.ts`: `generateVideo` submits a job, polls it
and downloads the result inside one call, and every failure on the way is
thrown as a transport error. `withTransportRetries` in
`src/core/run-context.ts` then repeats the whole call, which submits and pays
for a new job: up to four jobs for one attempt. Speech and image generation
have the same shape wherever a result is fetched in a second request.

What I expect: after the provider has accepted a request, polling and
downloading are retried against that same job or link, inside the gateway,
with backoff. If the result still cannot be fetched, throw a `ProviderError`
of kind `timeout`. Only a failure of the submission itself may be a transport
error.

Add unit tests under `test/unit/` that drive the gateway with a stand-in for
the network and show that one failed poll and one failed download lead to
exactly one submission. If the gateway cannot be given a stand-in today,
change its constructor so that it can; do not reach the real network.

## 2. ffmpeg and ffprobe need a time limit (`SPEC.md`, section 8)

`src/core/media.ts` waits for a child process for ever. Kill a process that
runs longer than `LIMITS.toolTimeoutSec` and throw an ordinary `Error` that
names the tool and the limit, so the run stops as a crash and can be resumed.
Add a unit test with a process that never exits and a short limit.

## 3. A message that says something that did not happen

`src/stages/speech.ts`: when the pronunciation judge answers `yes` on the last
allowed attempt, the gate's details say that the one new take this check may
ask for "was already made". None was. Say what happened.

## 4. The command line

`src/cli.ts` needs `--fresh`, and has to refuse it together with `--resume`
(exit 2). Check that the failure message still prints a resume command that
now does something.

## Leave alone

- The heteronym list in `src/core/text.ts` and how years are turned into words.
  Both wait for the first live run.
- The model slugs, voices and prices in `src/config/` and in the gateway. They
  are placeholders until there is an API key.

## When you are done

Update `agent-notes/PROGRESS.md` and `agent-notes/DECISIONS.md`. For the
resume and the fresh run, write down in one or two sentences how the mechanism
works, so that the next reader does not have to rediscover it from the code.

## Where things stand

Written by the runner from `npm run verify`. This is session 7 of at most 12.

21 of 21 acceptance criteria are met.

Every criterion is met.
