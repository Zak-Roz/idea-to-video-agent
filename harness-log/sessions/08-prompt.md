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


## From the owner of this repository

A person wrote the note below for this run. It ranks below `SPEC.md` and the
acceptance tests, and above your own preferences. It is work to do in
addition to the criteria, not instead of them.

# Owner's brief: after the live spike (2026-12-10)

There is an API key now, and I ran one call of every kind against the real
providers. The pipeline as it stands could not have made a video: three of the
gateway's requests were refused. `SPEC.md` is v0.5; read section 11 in full,
it is what the providers were seen to do, and search for "(v0.5)" for the
rest. The contract types, the limits and the fake providers changed with it,
so the gate starts red: typecheck first, then AC-06, AC-09, AC-15 and AC-22.

The fakes now refuse what the real providers refused. What they cannot check
is the real gateway. That part is on you and on the reviewer, with unit tests
against a stand-in for the network, as in `test/unit/gateway-fetch.test.ts`.
You still have no key and must not try to reach the paid API.

## The gateway (`src/providers/openrouter/`)

1. Speech. Ask for `mp3` and for `output_delivery: "url"`. The answer is then
   JSON with `url`, `expires_at` and `media_type`, which the SDK's types do
   not describe: read the documentation for how to call the endpoint for that
   answer. Download the bytes from the link. The link redirects once; keep the
   address it leads to as `remoteUrl`, because one of the talking models
   refuses a redirect. If no link comes back, that is a refused request, not a
   take. The cost is not in the answer: SPEC section 11 says where it is.
2. Talking clip. The keyframe and `audioUrl` go in `input_references`; no
   `frame_images`, no duration. Send an aspect ratio only to a model whose
   catalog entry lists aspect ratios.
3. Resolution. `quality` replaces `resolution` in the request. Pick the
   resolution from what the model's catalog entry offers: the lowest for
   `draft`; 720p, or the lowest above it, for `final`.
4. Preflight. Also check each configured voice against the speech model's
   catalog entry, and report `unknown_voice`.
5. Estimates. Take them from the catalogs' price lists where they have one
   for the model, and from the table in SPEC section 11 otherwise. The key
   names differ from model to model; look at the catalogs.
6. `src/config/models.ts`: the voices are `sarah` and `george`.

Unit tests I expect, with the stand-in network: the body of the speech request
and what is done with its JSON answer, including the redirect; the body of the
talking-clip request for both talking models; the resolution chosen for
`draft` and `final` for each of the four video models; an unknown voice at
preflight.

## The pipeline

7. Assembly: SPEC section 4, "How the dialogue shot is built". Read a clip's
   picture from the video stream that is not an attached picture, wherever it
   sits in the file.
8. Truncation: SPEC section 7.1. Measure it with ffmpeg; no new dependency.
9. A take's link: SPEC sections 8 and 9. The cache rule and the check before
   the talking request are two different things; both have a test in AC-22.
10. Files are named by what they hold: a take that is mp3 is `take-<n>.mp3`,
    a keyframe that is JPEG is `<shotId>-<n>.jpeg`.

## One small thing from the last run

After a resume the speech stage gives all three attempts of the new set to the
alternate voice. A set is two attempts in the first voice and one in the
other, every time, as the clips already do it.

## Leave alone

The heteronym list in `src/core/text.ts` and how years are turned into words.
The first full live runs come after this session and will say what to change.

## When you are done

Update `agent-notes/PROGRESS.md` and `agent-notes/DECISIONS.md`. In
`DECISIONS.md`, say for each of the points 1 to 5 what you could confirm from
the documentation and what you had to assume, so that the next live run knows
where to look first.

## Where things stand

Written by the runner from `npm run verify`. This is session 8 of at most 12.

3 of 22 acceptance criteria are met.

Broken checks, which come before any criterion:

- typecheck:
```
src/core/run-context.ts(304,34): error TS2739: Type '{ format: TtsResponse["format"]; costUsd: number | null; audio: Uint8Array<ArrayBufferLike>; }' is missing the following properties from type 'TtsResponse': remoteUrl, remoteUrlExpiresAt
src/providers/openrouter/gateway.ts(326,5): error TS2739: Type '{ audio: Uint8Array<ArrayBufferLike>; format: "wav"; costUsd: null; }' is missing the following properties from type 'TtsResponse': remoteUrl, remoteUrlExpiresAt
src/providers/openrouter/gateway.ts(409,33): error TS2339: Property 'resolution' does not exist on type 'AudioDrivenVideoRequest'.
src/providers/openrouter/gateway.ts(419,33): error TS2339: Property 'resolution' does not exist on type 'ImageToVideoRequest'.
src/stages/intake.ts(20,54): error TS2366: Function lacks ending return statement and return type does not include 'undefined'.
src/stages/shots.ts(254,11): error TS2322: Type '{ model: string; imagePath: string; aspectRatio: "9:16"; resolution: string; attempt: number; kind: "audio_driven"; audioPath: string; durationSec: number; prompt: string; } | { model: string; ... 6 more ...; durationSec: number; }' is not assignable to type 'VideoRequest'.
  Type '{ model: string; imagePath: string; aspectRatio: "9:16"; resolution: string; attempt: number; kind: "audio_driven"; audioPath: string; durationSec: number; prompt: string; }' is not assignable to type 'VideoRequest'.
    Type '{ model: string; imagePath: string; aspectRatio: "9:16"; resolution: string; attempt: num
```

Criteria not met yet:

- AC-02 quoted line: AC-02 a quoted line reaches the speech model unchanged the speech model receives the exact bytes of the quoted span: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-03 generated line: AC-03 a generated line is taken from the script model and spoken as written: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-05 verbatim gate: AC-05 verbatim gate passes on the first take when both recognizers hear the line: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-06 truncation: AC-06 truncation gate accepts a complete take with next to no silence after its last word: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-07 duration: AC-07 duration planning stretches the establishing shot so that a very short line still gives 8 seconds: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-08 shot clips: AC-08 dialogue clip retries on the primary model after a refused request: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-09 assembly: AC-09 the assembled file is reported as the result of a passing run: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-11 resume: AC-11 resume continues a crashed run without paying again for finished stages: Error: promise resolved "{ exitCode: 1, …(4) }" instead of rejecting
- AC-12 cache: AC-12 artifact cache serves a second identical run from the cache, and pays for a different one: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-13 budget: AC-13 cost cap stops before the first call that would take the spend over the cap: AssertionError: expected 1 to be 3 // Object.is equality
- AC-14 reporting: AC-14 manifest is valid, on disk, and the same as what the run returned: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-15 preflight: AC-15 preflight exits 2 and names the voice when the speech model does not offer it: ZodError: [
- AC-16 typecheck, lint and architecture rules: see the typecheck, lint and architecture steps
- AC-17 pronunciation: AC-17 pronunciation check passes a take the judge has no complaint about: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-18 keyframes: AC-18 keyframe gate accepts two good keyframes and shows each of them to a judge of another model: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-19 resume after failure: AC-19 resume after a failed gate gives the failed stage new attempts and keeps the stages before it: AssertionError: expected 'speech' to be 'shots' // Object.is equality
- AC-20 fresh: AC-20 fresh run pays for every call again, and is what the next identical run replays: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-21 judge without verdict: AC-21 lip judge without a verdict asks again about the same clip when the call fails: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
- AC-22 provider requests: AC-22 the talking model's request carries the keyframe and the accepted take as a link to the same bytes: AssertionError: Failed: No take passed after 3 attempts: the take is cut off after its last word.
