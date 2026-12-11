# Progress

Kept by the implementing agent, for the next session. Newest entry first.
Each entry: what is done, what is next, what cost time and should not be
rediscovered.

## Session 19 (review of session 17 answered)

**Done.** `npm run verify`: **24 of 24**. BLOCKING finding (ambiguous
synchronous paid requests) had been fixed in session 16; the remaining gap is
closed: on any paid submission only 408/429/503 or a never-made connection is
retried, every other 5xx is a `timeout` (`declinedUnprocessed` in the
gateway). Unit tests extended (500, 502, 504, 524 for LLM/STT/image/speech).
NOTE on `runFinalQc` left as documented. Reasons: `DECISIONS.md`, session 19.

**Next.** As session 17: a live run with sound.

**What cost time.** Nothing. Reviewers may cite pre-fix behaviour: check
`git log` for an earlier answer before rewriting.

## Session 17 (SPEC v0.7, contract v7: the scene's own sound)

**Done.** `npm run verify`: **24 of 24**, 72 unit tests. Owner brief of
2026-12-10 (scene sound), all eight points; reasons in `DECISIONS.md`,
session 17 (including how the steadiest stretch is found):

1. `RunRequest.sceneSound` / `--no-sound` -> `RunOptions.sceneSound` (stored in
   `input.json`); the establishing request carries `sound`.
2. `src/stages/scene-sound.ts`: checks the clip's sound, writes
   `sound/scene.wav`, `sound/loop.wav`, `sound/bed.wav` (all listed as media).
3. Soft gate `sound.no_speech` via `checkVerbatim(..., "")`.
4. `withoutSoundNotes` / `wordsWithoutSoundNotes` in `src/core/text.ts`.
5. Assembly attempt 2 (and later) builds without the bed.
6. `renderTimeline` mixes to `sound/mix.wav`, then sets loudness on the mix.
7. Gateway: `generate_audio: request.sound`; unit test in
   `gateway-requests.test.ts`.
8. Keyframe judge: `mouthClosed` only warns.

New unit tests: `test/unit/scene-sound.test.ts`.

**Next.** A live run with sound: confirm the real clip's AAC track decodes,
that the recognizers' notes on the real bed are stripped (formats seen live:
`[background noise]`, `[sighs]`), and listen to the loop seam.

**What cost time.** ffmpeg `asplit` feeding a chain of `acrossfade` ends after
the first copy (output 0.9 s instead of 3.9 s); give each copy its own `-i`.
The run's `sound/` directory must be created before ffmpeg writes into it.

## Session 16 (review of session 15 answered)

**Done.** `npm run verify`: **23 of 23**, unit tests extended. Review findings
(reasons in `DECISIONS.md`, session 16):

- BLOCKING fixed: LLM, transcription and image submissions go through
  `submitOnce` in `src/providers/openrouter/gateway.ts`, so an answer lost
  after sending (dropped connection, timed-out request, 504) is a `timeout`
  and is never sent again. The old `guarded` helper is gone. New tests:
  "a synchronous paid request whose answer is lost" in
  `test/unit/gateway-requests.test.ts` (SDK paths `/chat/completions`,
  `/audio/transcriptions`, `/images`).
- NOTE on standalone `runFinalQc`: documented as an inspection entry point
  with bounded cost; the locked `FinalQcInput` has no place for a cap.

The owner brief (voice suits the character) was carried out in session 14.

**Next.** The first live run, as in session 13; also check how the real
provider reports a lost LLM/STT/image answer.

**What cost time.** Nothing. The image provider method is `generate`, not
`generateImage` (the latter is the gateway-internal function name).

## Session 14 (contract v6: the voice suits the character)

**Done.** `npm run verify`: **23 of 23**, 60 unit tests. Owner brief of
2026-12-10 (voice) carried out, all four points:

1. The script prompt asks for `character.voiceKind` ("female" or "male") as
   suits the character described; it names no voice.
2. `chooseVoices` returns the two voices of that kind; `voiceFor` gives two
   attempts in the first and one in the second per set, resumes included.
   The other kind is never used.
3. `DEFAULT_MODELS.voices`: female `sarah`, `jessica`; male `george`, `brian`.
4. Preflight checks all four; the unknown-voice unit test now puts `Rachel`
   among the male voices. New unit test for `chooseVoices`.

Sound other than the voice was left alone (music is being decided elsewhere).

**Next.** A live run with a male character to confirm `voiceKind` comes back
sensibly from the real script model; nothing open on the offline side.

**What cost time.** Nothing. The typecheck errors listed by the runner were
the whole map of what to change.

## Session 13 (review of session 12 answered; contract v5)

**Done.** `npm run verify`: **22 of 22**, 59 unit tests. Both BLOCKING findings
fixed (details and reasons in `DECISIONS.md`, session 13):

- `parseIdea` rejects more than 3 sentences (outside the quoted line) with
  `too_long`, exit 2. `countSentences` in `src/core/text.ts`;
  `test/unit/sentences.test.ts`. No dedicated reason exists in the contract:
  `CONTRACT-ISSUES.md`, session 13.
- The speech request is no longer sent again after a failure that may have
  reached the provider (dropped connection, timeout, 504): that is a
  `timeout`. Only a refused connection or an answered 408/429/5xx stays
  `transport`. Tests in `test/unit/gateway-requests.test.ts`.
- Plain-fetch requests (speech, its download, generation cost, image download)
  have a 120 s abort timeout.

The owner brief of 2026-12-10 (points 1 to 10, voices 2 + 1 after resume) was
carried out in session 8; nothing in it was left open. Contract v5 turned
AC-06 green with no code change.

**Next.** The first full live run. Check first the "assumed" items of
`DECISIONS.md`, session 8 (`expires_at` format, `prompt` on talking models,
when the speech generation record appears). Heteronyms and years left alone.

**What cost time.** Nothing. In `gateway-requests.test.ts` the speech `routes()`
helper is now at module level, so other describe blocks can use it.

## Session 11 (no contract change since session 8)

**Done.** `npm run verify`: 21 of 22, unchanged. The last commit touching
`test/fakes/audio.ts`, `src/contracts/`, `test/support/`, the AC-06 test or
`SPEC.md` is still b43a5c6 (v4). Re-read `synthesizeTake`: the speech is a
constant-amplitude tone ending in a linear 80 ms decay, so with
`tailSilenceSec: 0` the last 60 ms cannot be more than 7.3 dB below the take's
RMS; SPEC 7.1 asks for 9 dB. No code change was made. The owner brief of
2026-12-10 was carried out in session 8 (see that entry).

**Next.** A person decides AC-06 (`CONTRACT-ISSUES.md`, session 8). Session 12
is the last one: if the contract has moved, run
`npx vitest run test/acceptance/ac-06-truncation.test.ts` first. If it has not,
there is nothing to do for AC-06.

**What cost time.** Nothing. The session's git hook refuses listing tags, and
also any command whose text names a refused git subcommand (even inside a
heredoc). Check the contract with
`git log --oneline -3 -- test/fakes/audio.ts src/contracts/ SPEC.md`.

## Session 10 (no contract change since session 8)

**Done.** `npm run verify`: 21 of 22, unchanged. The last contract commit is
still b43a5c6 (v4); `test/fakes/audio.ts`, the AC-06 test and `LIMITS` are as
in session 8. Re-derived the bound independently: the fake's 80 ms linear decay
leaves the last 60 ms at RMS 0.75/sqrt(3) of the tone, a drop of at most
7.3 dB against any RMS reference, under the 9 dB of SPEC 7.1. No code change
can pass AC-06's first case without departing from SPEC 7.1, so none was made.

**Next.** Unchanged: a person decides AC-06 (see `CONTRACT-ISSUES.md`,
session 8). After that, the first full live run, starting with the "assumed"
items in `DECISIONS.md`, session 8.

**What cost time.** Nothing. Check `git log -- test/fakes/audio.ts
src/contracts/policy.ts test/acceptance/ac-06-truncation.test.ts` first; if the
last commit is still b43a5c6, AC-06 is still blocked.

## Session 9 (no contract change since session 8)

**Done.** `npm run verify`: 21 of 22, unchanged. The contract is still v4, so
AC-06 is still blocked by the issue in `CONTRACT-ISSUES.md` (session 8).
Re-checked the arithmetic against `test/fakes/audio.ts`: the last 60 ms of a
linear 80 ms decay have an RMS of at most 0.75/sqrt(3) = 0.43 of the tone, so
no RMS measure against the whole take can reach 9 dB (at most 7.3 dB, less with
the lead-in silence counted). Only a peak-based reference would pass, and SPEC
7.1 and `LIMITS` say RMS, so the measure stays as written. Spot-checked the
owner brief of 2026-12-10 (points 1 to 10, the resume voice fix, the unit tests
in `test/unit/gateway-requests.test.ts`): all in place from session 8.

**Next.** Unchanged: a person decides AC-06 (longer decay in the fake, shorter
window, or lower limit). Once the contract moves, re-run
`npx vitest run test/acceptance/ac-06-truncation.test.ts`; no code change
should be needed. Then the first full live run, starting with the "assumed"
items in `DECISIONS.md`, session 8.

**What cost time.** Nothing. If AC-06 is still red and the contract tag has not
changed, do not spend the session on it.

## Session 8 (SPEC v0.5, contract v4, owner brief after the live spike)

**Done.** `npm run verify`: everything green except AC-06, **21 of 22**.
AC-06's first case contradicts SPEC 7.1 as the fakes render it (7.07 dB where
9 dB is required, measured with the contract's own helper); written up in
`CONTRACT-ISSUES.md`, session 8. Do not tune the measure to that scenario; a
person has to change the fake, the window or the limit.

- Pipeline: truncation by end level (`endDropDb`); the talking clip driven by
  the raw take and its link; holds at assembly (`tpad`); `0:V:0` everywhere so
  a thumbnail stream is never read as the clip; the cache refuses takes whose
  link runs out; the shots stage checks the link before every talking request
  and stops without a resume command; voices 2 + 1 in every set; file names by
  format; `unknown_voice` message; voices `sarah`, `george`.
- Gateway (owner points 1 to 5): speech by plain `fetch` with
  `output_delivery: "url"`, manual redirect, `remoteUrl` = final address, cost
  from `GET /generation`; talking/silent bodies; resolution from the catalog
  (`catalog.ts`); preflight voices; estimates from `pricing_skus`, else SPEC 11's
  table. What is confirmed and what is assumed: `DECISIONS.md`, session 8.
- Unit tests: `test/unit/gateway-requests.test.ts` (all of the owner's list)
  on `test/unit/stand-in-network.ts`, which also serves trimmed copies of the
  real public catalogs (`test/unit/fixtures/`, fetched 2026-12-10, free and
  unauthenticated). `gateway-fetch.test.ts` now uses the shared helper.

**Next.** A person decides AC-06 (see CONTRACT-ISSUES). Then the first full
live run; check the "assumed" items in DECISIONS session 8 first (format of
`expires_at`, whether talking models take `prompt`, whether the speech
generation record is there at once). Left alone as asked: heteronyms, years.

**What cost time.** Little. The SDK's `getVideoContent` refuses a reply without
a `video/*` content type, so stand-in replies need one. The SDK validates the
`/generation` answer strictly (about forty required fields), which is why the
cost is read with a plain request. The public catalogs at
`https://openrouter.ai/api/v1/{videos/models,audio/speech/models,...}` are
reachable from the sandbox and cost nothing; use them instead of guessing.

## Session 7 (review of session 6 answered)

**Done.** `npm run verify` passes, 21 of 21.

- BLOCKING 1, cache replacement could lose a paid response: fixed. `put` now
  swaps `entry.json` by an atomic rename and names a per-write blob file.
  `test/unit/cache.test.ts`.
- BLOCKING 2, video resubmitted after an ambiguous failure: fixed.
  `submitOnce` in the gateway turns a timed-out or dropped submission (or 504)
  into `timeout`; only failures that prove no job exists stay `transport`.
  Three new cases in `test/unit/gateway-fetch.test.ts`.
- BLOCKING 3, placeholder cost estimates: answered in `DECISIONS.md`
  (Session 7) with SPEC 10 and 11: needs the live spike (V6); not doable offline.
- The owner's items 1 to 4 were already done in session 5.

**Next.** Live spike (V1 to V7), then catalog prices from `pricingSkus` /
image `pricing` lines / speech endpoints, `eval:live`.

**What cost time.** Nothing. The SDK's `ConnectionError` wraps the fetch
`TypeError`, whose `cause` carries the system error `code`; that is how
`neverSent` tells a refused connection from a dropped one.

## Session 5 (SPEC v0.4, owner review of 2026-12-09)

**Done.** `npm run verify` passes, 21 of 21.

- AC-19 `--resume` after a failed gate or the cost cap, AC-20 `--fresh`,
  AC-21 judges asked again without a verdict. How each works is written down in
  `DECISIONS.md`, "Session 5": read that before touching `run.ts`,
  `graph/pipeline.ts` or `core/cache.ts`.
- Owner item 1: the gateway retries polls and downloads against the accepted
  job or link (`fetchAccepted`) and ends with a `timeout`; a constructor option
  `fetcher` replaces the network. Unit tests in `test/unit/gateway-fetch.test.ts`.
- Owner item 2: `runProcess` kills tools after `LIMITS.toolTimeoutSec`
  (`ToolTimeout`, a plain Error, so a crash). `test/unit/tool-timeout.test.ts`.
- Owner item 3: the pronunciation warning now says either that the check
  already asked for its one new take, or that no attempt was left.
- Owner item 4: `--fresh` on the command line; with `--resume` it exits 2. The
  resume command printed after a failure now really continues the run; after the
  cost cap it names a higher `--max-cost`.
- Left alone as asked: heteronyms, year words, model slugs, voices, prices.

**Next.** Unchanged: live spike (V1 to V7), catalog prices, `eval:live`.
Possibly a unit test for the speech stage's pronunciation messages (only
covered through AC-17 now).

**What cost time.** Nothing much. LangGraph `updateState(config, values,
asNode)` with a conditional edge works as expected for the rewind. The global
`fetch` must be wrapped (`(i, init) => fetch(i, init)`) to fit the SDK's
`Fetcher` type. Run `npm run format` before `verify`: biome's format check
fails the gate otherwise.

## Session 4 (review answered)

**Done.** Both BLOCKING review findings fixed; `npm run verify` passes, 18 of 18.

- Gateway: `toProviderError` now maps only `ConnectionError` and
  `RequestTimeoutError` to `transport`; other `HTTPClientError`s are
  `rejected`. Body reads and remote downloads go through `download()`, which
  turns raw network errors into `ProviderError("transport")`.
- Manifest: `RunContext.media()` writes a ledger, `artifacts.jsonl`; the report
  merges it with state artifacts and re-hashes from disk (`mediaOfRun` in
  `stages/report.ts`). Media from a failed stage is now listed.
- Unit tests: `test/unit/pure.test.ts` (error kinds) and
  `test/unit/report-artifacts.test.ts` (ledger recovery, rewritten file).
- The review's "Not verified" items are the same open live-spike items (V1 to V7)
  listed under session 2's "Next". They still need a key.

**Next.** Unchanged from session 2: live spike, catalog prices, `eval:live`.

## Session 2

**Done.** The whole offline pipeline. Inside this session's sandbox,
`npm run verify` shows 17 of 18 criteria met. The 18th, AC-15's command-line
case, fails only there, for a sandbox reason; see below and
`CONTRACT-ISSUES.md`. Every other AC-15 case passes.

Layout of `src/`:

- `index.ts`: the API surface. `run.ts`: `runPipeline` (run dir, run id, resume,
  result message).
- `core/`: `text.ts` (input rules, lint, normalizer, from session 1),
  `media.ts` (ffmpeg/ffprobe wrappers, spawn with argument arrays),
  `cache.ts`, `hash.ts`, `errors.ts` (`StageFailure`, `BudgetExceeded`),
  `services.ts` (transport retries with backoff), `run-context.ts` (the
  per-run context: events, gates, cost cap, cache, redaction, media writes),
  `verbatim.ts` (two recognizers plus a tie-break, shared by speech and final QC).
- `stages/`: one plain function per stage: `intake` (with preflight),
  `script`, `speech`, `keyframes`, `shots`, `assemble`, `final-qc` (the pure
  gate, also behind `runFinalQc`), `final-qc-stage` (in-run wrapper), `report`
  (manifest folded from `events.jsonl`).
- `graph/pipeline.ts`: LangGraph wiring with `SqliteSaver` in
  `checkpoints.sqlite`, `thread_id = runId`. Resume is `invoke(null, config)`.
- `providers/openrouter/gateway.ts`: the real gateway, written from the
  installed `@openrouter/sdk` 1.5.193 types. Never run against the API.
- `config/models.ts`: model slugs. `cli.ts`: the command line.
- `test/unit/pure.test.ts`: a few unit tests.

**Next.**

1. Live spike once a key exists (SPEC 11, V1 to V7). The gateway marks each
   unverified point with "Unverified (Vn)". The open questions: how the
   audio-driven video model takes its audio (currently an `audio_url`
   `inputReferences` entry with a data URL, plus a `first_frame` image), the
   speech model's voice names (the placeholders are `Rachel` and `Adam` in
   `config/models.ts`), whether both recognizers return word timestamps,
   where each response reports cost, and video polling.
2. Replace `ESTIMATED_USD` in the gateway with catalog prices (V6).
3. `npm run eval:live` and `evals/golden.jsonl` (SPEC 13) do not exist yet.
4. More unit tests for the stages, if time allows.

**What cost time, so you don't have to rediscover it.**

- The AC-15 command-line test spawns `node --import tsx src/cli.ts` with no
  `TMPDIR`. Inside the agent sandbox `/tmp` is read-only, so tsx dies with
  `EPERM mkdir /tmp/tsx-501` and the test fails in-session whatever the code
  does. Check the CLI by hand instead:
  `env -i PATH="$PATH" HOME="$HOME" TMPDIR="$TMPDIR" node --import ./test/support/no-network.mjs --import tsx src/cli.ts "idea"; echo $?`
  should print the key message and `2`.
- `npx tsx file.ts` fails in the sandbox (IPC pipe under /tmp). Use
  `node --import tsx file.ts`.
- LangGraph refuses a node name that equals a state key. That is why the
  nodes are `writeScript` and `makeKeyframes`.
- A crash in a LangGraph node comes out of `invoke` as the same error object.
  The checkpoint before that node survives, and `invoke(null, config)`
  continues from it.
- The fake image model reports `costUsd: null`, so cost entries fall back to
  the estimate with source `estimated`. AC-14 checks for this.
- The full acceptance suite takes about 1 to 2 minutes, because the fakes
  render real media.
