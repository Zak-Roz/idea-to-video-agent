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

Written by the runner from `npm run verify`. This is session 13 of at most 12.

22 of 22 acceptance criteria are met.

Every criterion is met.
