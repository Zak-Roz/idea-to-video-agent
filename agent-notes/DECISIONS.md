# Decisions

Choices the implementing agent made where the spec left one open. One entry
each: the choice, the reason, the section of `SPEC.md` it concerns.

- **Retries live inside each stage function; the graph has one node per stage.**
  Conditional edges route a handled failure to `report` and a failed final
  check back to `assemble` (with `assembleAttempt` in the state). Simpler than
  one node per attempt, and stages stay plain functions testable without the
  graph. (12, 8)
- **The manifest is folded from `events.jsonl`.** Gates, attempts, costs and
  stage durations are events first; `report` builds the manifest from them. A
  crashed run's paid calls therefore stay in its cost total after `--resume`,
  and the cost cap on resume starts from the spend already logged. If a node
  crashes halfway, gates it recorded before the crash appear again when it
  reruns on resume. (5, 9, 10)
- **Media file list lives in the graph state** (`artifacts`, appended per node,
  last entry per path wins), so a rebuilt `final.mp4` is listed once with its
  final hash. Lip-judge contact sheets and the extracted final sound track are
  included: they are media files of the run. (5)
- **Preflight runs inside the intake node**, before the input rules, and is
  recorded as gate `preflight.environment` under stage `intake` (there is no
  preflight stage name). It is not repeated on `--resume`. (3, 11)
- **`--resume` of an unknown run id** returns exit 2 with an in-memory manifest
  and writes nothing: creating a directory for a run that never existed would
  leave a fake run behind. The id must match the run-id format before it is
  used in a path. (3)
- **A request with neither idea nor resume id** is a new run with an empty idea;
  intake rejects it as `empty`, so it gets a manifest like any invalid input. (3)
- **Shot ids are `establishing` and `dialogue`.** Line id is
  `line-<first 12 hex of sha256>`. (5)
- **The quoted-mode script model sees the line text** (models may read it), with
  an instruction not to quote it; its schema still has no field for it. A model
  answer with an extra field (such as `line`) fails `script.schema` and is
  retried with the issue fed back. (6)
- **A generated line outside 6 to 20 words fails `script.schema`**, not
  `script.lint`: it is a shape rule, and the lint is about pronunciation. (6)
- **An unknown `character.voice` from the script model** is replaced by the first
  configured voice instead of failing the script. The alternate voice for the
  third take is the first configured voice that differs. (8)
- **Speech gate order per take:** text identity, length (before any recognizer
  is paid for), verbatim, truncation; the pronunciation judge only hears takes
  that passed every hard gate. Truncation uses the latest word end over all
  transcripts of the take. (7.1)
- **Pronunciation `yes`** records `fail` (soft) and makes one new take. A second
  `yes` records `warn` and keeps the take. If the new take then fails a hard
  gate on every remaining attempt, the earlier take is kept, so the soft check
  can never fail the run. (7.2)
- **The dialogue clip is made before the establishing clip**: it is the one more
  likely to fail, so the run stops before paying for the other. (4, 8)
- **Establishing duration is whole seconds**: `ceil(9 - paddedSec)`, clamped to
  3..8 and to what keeps the total under 30 s. Aiming at 9 s leaves margin over
  the 8 s minimum after frame rounding; many video models take integer seconds.
  (4, 7.4)
- **Fallback clip attempts are numbered on from the primary's** (1, 2, then 3),
  so `clips/<shotId>-<n>.mp4` never collides. (8)
- **Clip checks**: all deterministic checks run on every clip (format, motion,
  duration) so each failing one is reported; the lip judge runs only when they
  all pass. Lip frames are sampled at 8 fps over `[leadIn, leadIn + raw take]`
  as 4x3 contact sheets; the denser re-check uses 16 fps. One
  `clip.lip_activity` gate per clip, after any re-check. (7.4)
- **A clip refused on every attempt** fails with gate `null` (no gate was
  evaluated); the message names the last model and error kind. (8)
- **Assembly** scales and crops each clip to 720 x 1280 at 30 fps, places the
  padded take at the dialogue start, applies a gain computed from the padded
  take's measured loudness, and adds a limiter only when the predicted true peak
  would pass -1.5 dBTP. The dialogue shot is cut to the padded take's length
  (rounded up to a frame). (6, 7.5)
- **Cache keys** hash content, never paths or run ids: stage, a stage version,
  capability, model, request parameters, attempt and the SHA-256 of every input
  file. Derived media is written with ffmpeg's bit-exact flags so it hashes the
  same on every run. (9)
- **Cost cap check** is `spent + estimate > cap` before every try of a paid call,
  including transport retries; a cache hit costs nothing and is not checked. (10)
- **OpenRouter gateway estimates** are fixed, deliberately high per-call prices
  (`ESTIMATED_USD`) until the live spike gives catalog prices (V6). (10, 11)
- **Default voices** are placeholders (`Rachel`, `Adam`) until V3 says how the
  speech model names voices. (11)
- **SDK client errors** (review, session 4): only `ConnectionError` and
  `RequestTimeoutError` are `transport`; every other `HTTPClientError`
  (invalid request, aborted, unexpected) is `rejected`, because sending it again
  would fail the same way. A network failure while reading a result body or
  downloading a remote file is `transport`. (8; `ProviderErrorKind`)
- **Media ledger** (review, session 4): `RunContext.media()` appends every file
  it describes to `runs/<runId>/artifacts.jsonl` the moment it is written. The
  report merges graph-state artifacts with this ledger and re-hashes each file
  that still exists, so media from a stage that failed after writing is listed
  and every entry matches the bytes on disk. The extra file is not in the
  section 9 layout; it is bookkeeping like `events.jsonl`. (5, 9)

### Session 5 (owner review of 2026-12-09, SPEC v0.4)

- **How `--resume` works.** A crashed run has a pending LangGraph checkpoint and
  simply continues (`invoke(null)`). A run that ended (manifest written) on a
  failed gate or the cost cap is rewound: `runGraph` calls `updateState` with
  `outcome: null` *as* the node before the failed stage (`REWIND_AS` in
  `graph/pipeline.ts`), so that node's edge picks the failed stage next, and the
  graph runs on from there. Passed and invalid runs are left alone. (3, 8)
- **Extra attempts after a failed gate are "rounds".** `options.rounds` = 1 +
  the number of `run_end` events with status `failed` in `events.jsonl` (a
  crash writes none, so a crash inside a resumed run does not add a round). Each
  stage allows `ATTEMPTS.x * rounds` attempts (`ctx.allowed`) and always starts
  at attempt 1: the earlier attempts replay from the cache for free and fail
  again, then new attempt numbers are new generations. Simpler than storing a
  per-stage offset, and it re-records the earlier gates (the manifest lists
  them twice). Clip plans repeat the whole set: P, P, F, P, P, F. (8)
- **A resume after `assemble`/`final-qc` rewinds to just after `shots`** and
  adds one to `assembleAttempt`, so the file is rebuilt. (8)
- **`--max-cost` and `--quality` given with `--resume` are written back to
  `input.json`**, so a later resume uses the latest cap. The resume command after
  the cost cap names twice the old cap. (3)
- **How `--fresh` works.** Every cache entry records the run id that paid for it
  (`writer` in `entry.json`). A fresh run (`options.fresh` in `input.json`, so it
  survives a crash and resume) reads only entries whose writer is itself, and its
  writes replace older entries, so the next plain run replays it. (9)
- **Judges** go through `core/judge.ts` `askJudge`: up to `ATTEMPTS.judgeAsks`
  asks with the same cache key. An off-schema answer is paid for but not cached
  (`cacheable` in `RunContext.paid`, applied to every LLM call, the script
  model's included), and a failed call is never cached, so the next ask is a new
  call. No verdict on a hard judge: the gate is recorded as `fail` and the stage
  ends at once (no replacement). The pronunciation judge records `warn`. (7.6)
- **Gateway result fetching** (`fetchAccepted` in the gateway): after a request
  is accepted, polls, video downloads and image-link downloads are retried
  `ATTEMPTS.transportRetries` times with `backoffMs`, then fail as `timeout`. A
  non-transient failure while fetching is also a `timeout`. A speech body
  (stream of the accepted request) cannot be fetched again, so a failure reading
  it is a `timeout` at once. `OpenRouterOptions.fetcher` replaces the network,
  for the SDK and for downloads. (8)
- **Tool time limit**: `runProcess` takes `timeoutMs` (default
  `LIMITS.toolTimeoutSec`), kills with SIGKILL and rejects with `ToolTimeout`, a
  plain `Error` subclass whose message names the program and the limit. (8)

### Session 7 (review of session 6)

- **Cache replacement is atomic** (BLOCKING 1, fixed). An entry is a directory
  `<key>/` with `entry.json` and a blob file named by it (`blobFile`, a fresh
  `blob-<tag>` per write; entries without the field use `blob`). `put` writes
  the new blob, writes `entry.json.<tag>.tmp`, renames it over `entry.json`
  (atomic on one file system), then removes the old blob. A crash at any point
  leaves the old or the new entry readable, never none; leftovers are an
  orphan blob or `.tmp` file, which `get` ignores. Test: `test/unit/cache.test.ts`. (8, 9)
- **A video submission that may have reached the provider is not sent again**
  (BLOCKING 2, fixed). The SDK has no idempotency key for video generation
  (only private endpoints have one), so `submitOnce` in the gateway decides from
  the failure: an HTTP error status other than 504, or a connection that was
  never made (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`,
  `EHOSTUNREACH`, `UND_ERR_CONNECT_TIMEOUT` in the cause chain), stays
  `transport` and the pipeline retries it; a request timeout, a dropped
  connection or a 504 becomes `timeout`: the attempt fails, nothing is
  resubmitted. That costs at most an attempt, never a second paid job. Only
  video does this: for the synchronous calls (LLM, speech, recognizers, image)
  SPEC 8 lists timeouts among the transport errors to retry, and no job exists
  that could be recovered. (8)
- **Cost estimates stay placeholders** (BLOCKING 3, not fixed; the finding asks
  for what this session cannot do). SPEC 11 lists V6 "where each response
  reports cost" under "to verify in the live spike before this section is
  final", and AGENTS.md rule 6 forbids reaching the paid API. The catalog's
  pricing is not usable without that spike: video models expose `pricingSkus`
  as an opaque `{ [sku]: string }` map whose keys and units are undocumented in
  the SDK, image endpoints list `pricing` lines per unit/variant, and speech has
  no usage field in its response at all (the SDK returns a bare audio stream,
  hence `costUsd: null`). Mapping a request to those prices offline would be a
  guess dressed up as catalog data. The owner's note for this run also says to
  leave the prices in the gateway alone until there is a key. What SPEC 10
  requires and holds today: reported usage is used where the response type has
  it (`usage.cost` for chat, transcription, image, video); otherwise the entry
  is marked `source: "estimated"`, so the manifest never passes a guess off as
  reported; and the constants are deliberately high, so the cost cap errs
  toward stopping early. Replacing them is the first item of the live spike. (10, 11)

## Session 8 (SPEC v0.5, owner brief after the live spike)

Pipeline:

- **Truncation** is SPEC 7.1 to the letter: ffmpeg decodes the raw take to
  16 kHz mono s16le, the RMS of the last 60 ms is compared with the RMS of the
  whole take (`endDropDb`, `src/core/media.ts`). No new dependency. It runs
  after the verbatim gate, as before, so the gate order in the manifest is
  unchanged. See CONTRACT-ISSUES for the AC-06 conflict.
- **The talking clip is driven by the raw take** (`audioPath` = the raw take,
  `audioUrl` = its link, `durationSec` = its length). Its speech interval for
  the freeze and lip checks starts at 0 s of the clip. Its duration gate is
  "at least the raw take minus 0.25 s".
- **Assembly** pads the talking clip with `tpad` (clone mode): its first frame
  for `LIMITS.leadInSec`, its last frame up to the end of the padded take. The
  dialogue shot is exactly the padded take, rounded to a frame. The timeline
  schema has no field for the hold; `renderTimeline` takes it as an argument.
- **The clip's picture** is read with the stream specifier `V` (`0:V:0`,
  `[n:V:0]`): video streams that are not attached pictures, wherever they sit.
  `probe` picks the first video stream without `disposition.attached_pic`.
- **A take's link.** The cache does not replay a take whose link runs out
  within `LIMITS.linkSafetyMarginSec` (`reusable` in `RunContext.paid`; the call
  is made again and the entry replaced). Before every talking-clip request,
  cached or not, the shots stage checks the link; if it is too old the run ends
  with exit 1, gate null, a message naming the link, and **no resume command**
  (`Outcome.resumable = false`): SPEC 8 says such a run cannot be resumed.
- **Speech voices**: in every set of three attempts the third uses the
  alternate voice (`voiceFor`), so a resumed run gets 2 + 1 again.
- **File names** follow the bytes: `take-<n>.<format>` (mp3 from the real
  model), keyframes `<shotId>-<n>.<format>` (`jpeg` or `png`; the gateway
  decides by the JPEG magic bytes, since the model answers JPEG when asked for
  PNG).
- `STAGE_VERSION` is 2: the requests changed, old cache entries must not match.

Gateway, owner points 1 to 5: what the documentation confirmed and what is
assumed. **The next live run should look at the "assumed" items first.**

1. **Speech.** Confirmed in the API reference (`tts/create-speech.md`):
   `output_delivery: "url"` makes the answer `application/json` with `url`,
   `expires_at`, `media_type`; `response_format` `mp3`; without a signed URL
   (ZDR, no workspace, storage failure) untimed requests fall back to raw audio
   bytes. The SDK sends `Accept: audio/*` and models only the byte stream, so
   the request is a plain `fetch` with the key (`synthesize`). Confirmed in the
   public speech catalog: `sarah` and `george` are listed voices of
   `elevenlabs/eleven-v3`, formats `mp3` and `pcm`. The redirect is followed by
   hand (`redirect: "manual"`, up to 3 hops) and the last address is
   `remoteUrl`; no key is sent to the storage host. An answer that is not JSON
   with a `url` is `rejected` (paid but not a take: no cost entry is written for
   it). **Assumed:** the format of `expires_at` is not documented: an ISO
   string, Unix seconds and Unix milliseconds are all read; if it is missing,
   now + 23 h. A `media_type` other than mpeg/mp3/wav is refused. The cost is
   `data.total_cost` of `GET /generation?id=<X-Generation-Id>`, read with a
   plain request (the SDK's model of that answer requires about forty fields);
   a 404 is asked again (the record may lag), and if it cannot be read the
   estimate stands. **Not documented anywhere I found:** whether the
   generation record of a speech call exists at once.
2. **Talking clip.** Confirmed in the API reference (`submit-a-video-...`):
   `input_references` takes `image_url` and `audio_url` parts. The body is
   `model`, `input_references` [keyframe as data URL, take link], `prompt`,
   `resolution`, and `aspect_ratio` only when the catalog lists aspect ratios:
   `heygen/avatar-iv` lists them, `heygen/heygen-avatar-6-turbo` does not
   (catalog, 2026-12-10). No `frame_images`, no `duration`. **Assumed:** that
   the talking models accept the `prompt` field (the spike's request is not
   recorded in the repo); if one refuses it, drop it for that model.
3. **Resolution.** Confirmed in the video catalog: avatar-iv `720p, 1080p`;
   avatar-6-turbo `1080p, 2K`; grok-imagine-1.5-lite `480p, 720p, 1080p`;
   wan-3.0 `480p, 720p, 1080p`. So draft/final is 720p/720p, 1080p/1080p,
   480p/720p, 480p/720p (unit-tested). The API's own `quality` field is a
   different thing (`low`/`high` for models with `supported_qualities`) and is
   not sent. The catalog is read once per gateway on the first video request
   (or at preflight); unreachable is `transport`, a model missing from it is
   `rejected`.
4. **Preflight voices.** Confirmed: the speech catalog lists voices under
   `output_modalities[].supported_parameters.voice` with `type: "enum"` and
   `values`. A voice not listed is `unknown_voice`. If the entry lists no voices
   (`type: "unknown"`), nothing is reported, since the API reference says some
   providers accept unlisted voice ids.
5. **Estimates.** Confirmed from the catalogs of 2026-12-10: only the video
   catalog has price lists (`pricing_skus`), with model-specific keys:
   `duration_seconds` (avatar-iv, USD), `duration_seconds_1080p` /
   `duration_seconds_2k` (avatar-6-turbo), `cents_per_video_output_second_480p`
   + `cents_per_image_input` (grok, cents), `duration_seconds_480p` (wan). A
   per-second key naming the chosen resolution wins, else one naming none; keys
   starting `cents` are divided by 100; image-input keys are added once. The
   speech, image and transcription catalogs carry no price; the chat catalog
   prices tokens, which are not known before a call. Those use SPEC 11's table,
   at the top of each range (`FALLBACK_USD`, `catalog.ts`). Before the video
   catalog has been read (a resumed run skips preflight) the table is used
   too. **Assumed:** that billing seconds round up (`ceil`) for the estimate.

## Session 13 (review of session 12 answered)

- **BLOCKING 1, sentence limit: fixed.** `parseIdea` now rejects an idea of
  more than 3 sentences with exit 2 before any provider call (R1). The
  sentences are counted outside the quoted span, because the line has its own
  45-word limit and may itself be several sentences (section 3). A sentence
  ends at `.`, `!`, `?` or `…` followed by a space or the end; a known
  abbreviation (`Dr.`, `St.`, `p.m.`, ...) or a single initial does not end
  one, and `3.5` has no space after the point. The rejection reason is
  `too_long`, since `IdeaRejection` in `src/contracts/api.ts` has no reason for
  sentences (see `CONTRACT-ISSUES.md`, session 13); the message names the
  sentence count. The limit is a local constant, `IDEA_MAX_SENTENCES = 3`,
  because `LIMITS` has no entry for it. Only the upper bound is checked: an
  idea with words and no full stop is one sentence, and an empty one is
  already `empty`. (2, R1; 3)
- **BLOCKING 2, a lost speech answer could be paid twice: fixed.** As for the
  video submission in session 7: a failure of `POST /audio/speech` is a
  `transport` error (retried) only when the connection was never made
  (`neverSent`) or the provider answered with 408, 429 or a 5xx other than
  504. A dropped connection, a timed-out request or a 504 is a `timeout`: the
  attempt fails and nothing is sent again. Unit tests in
  `test/unit/gateway-requests.test.ts`, "a speech request whose answer is
  lost". (8, "A paid request is sent once"; 10)
- **NOTE in "Not verified", no time limit on plain requests: fixed.** The
  speech request, its download hops, the generation-cost read and the image
  download now carry `AbortSignal.timeout(120 s)`, the same as the SDK's
  `timeoutMs`. A timed-out download is retried against the same link by
  `fetchAccepted`; a timed-out speech request is a `timeout` as above. The
  other "Not verified" items (talking-model `prompt`, `expires_at` forms,
  generation record timing, link accessibility, real billing) still need the
  first live run; they are the "assumed" list of session 8.

## Session 14 (SPEC v0.6, owner brief: the voice has to suit the character)

- **The voice is looked up, never chosen.** `Script.character.voice` is
  `models.voices[voiceKind][0]`; the speech stage takes the pair
  `models.voices[voiceKind]` (`chooseVoices`) and `voiceFor` keeps the 2 + 1
  pattern per set. There is no fallback to the other kind anywhere, so a bad
  `voiceKind` can only come from the schema, which rejects it. (6, 8)
- **The manifest records the four voices as one string,** female then male,
  in configuration order (`allVoices` in `src/config/models.ts`). (9)
- **Preflight checks all four voices** against the speech model's catalog;
  a catalog entry that lists no voices still rules none out. (10, 11)

## Session 16 (review of session 15 answered)

- **BLOCKING, ambiguous synchronous requests: fixed.** The LLM call, the
  transcription and the image request now go through `submitOnce`, like the
  video submission and speech already did. A dropped connection, a timed-out
  request or a 504 is a `timeout` (the attempt fails; nothing is sent again);
  only a connection that was never made or an answered 408/429/5xx stays
  `transport` and is retried. Every stage already treats a non-transport
  `ProviderError` as a failed attempt, so no stage changed. The cost of the
  lost answer is not recorded, the known limit SPEC 8 names. Unit tests in
  `test/unit/gateway-requests.test.ts`. (8, 10)
- **NOTE, standalone `runFinalQc`: documented, not changed.** `FinalQcInput`
  (locked, `src/contracts/api.ts`) has no run directory and no cost cap, so
  there is nothing to cache into or cap against. It is an inspection entry
  point with bounded cost: one transcription per recognizer in `models.stt`,
  retried only when it cannot have reached the provider (now true after the
  fix above). Stated in its doc comment in `src/index.ts`. The pipeline's own
  final QC runs through `RunContext` with cache, cap and cost events. (9, 10)

## Session 17 (SPEC v0.7, owner brief: the scene's own sound under the film)

- **How the steadiest stretch is found.** ffmpeg measures the clip's sound,
  mixed to mono, in 0.1 s windows (`asetnsamples` + `astats` RMS level,
  printed by `ametadata`; `levelProfile` in `src/core/media.ts`). Every run of
  15 consecutive windows (1.5 s) is a candidate; a candidate with any window
  under -70 dBFS is left out, so digital silence never counts as steady. The
  candidate whose window levels have the smallest standard deviation (in dB)
  wins, the earliest on a tie (`steadiestStretch` in
  `src/stages/scene-sound.ts`). A stretch that holds an event has a large
  spread, so the event is never looped. No audible stretch: no bed. (4)
- **The bed's level comes from that stretch:** its integrated loudness
  (ffmpeg `ebur128` on `sound/loop.wav`) is brought to -35 LUFS, and the same
  gain is used on the clip's sound under the first shot, so a loud event keeps
  its place and does not lower the rest. (4)
- **Bed layout:** the clip's sound up to the cut; the loop (repeated with
  0.3 s equal-power `qsin` crossfades, 3.5 dB lower) crossfades in over the
  last 0.3 s before the cut; 0.5 s fade-in, 0.8 s fade-out; mono 48 kHz WAV
  exactly as long as the film. Each loop copy is a separate ffmpeg input:
  `asplit` into a chain of `acrossfade` silently ends after the first copy. (4)
- **Mix, then loudness.** `renderTimeline` first writes `sound/mix.wav` (float
  WAV: the take brought to the target loudness, the bed as made), measures it,
  then applies one gain and, if needed, the limiter in the final encode. (4, 7.5)
- **The check lives in the assemble stage, first build only.** Gate
  `sound.no_speech` (stage `assemble`, soft): `checkVerbatim` with `""` as the
  line, so two recognizers with nothing but notes pass and the tie-break is
  asked only when they disagree. `warn` on words, on a clip with no audio
  stream, on a recognizer failure (`ProviderError`), and on any error building
  the bed. Every build after the first (the second attempt, and builds after
  `--resume`) is without a bed: the bed is what the second build removes. (4, 8)
- **Sound notes are stripped in `compareVerbatim` from the transcript only**
  (`withoutSoundNotes`); `normalizeTranscript` is unchanged, so the line is
  never touched. Word timings are filtered in `checkVerbatim`
  (`wordsWithoutSoundNotes`), so `speechSpan` and truncation never see a note.
  The stored transcript keeps the recognizer's raw text. (7.1)
- **`--no-sound` with `--resume` exits 2:** a resumed run keeps the
  `sceneSound` stored in `input.json` (default true for runs stored before v0.7).
  (3)
- **The establishing prompt asks for the place's natural sound** "with no
  single voice standing out, no speech and no music" (SPEC 11 says that wording
  gave a murmur no recognizer heard words in). (4, 11)
- **Mouth question only warns** on any answer other than `yes`; `unsure`
  still fails on face fully visible and roughly frontal. (7.3)

## Session 19 (review of session 17 answered)

- **BLOCKING, ambiguous synchronous requests: already fixed, gap closed.** The
  LLM, transcription and image calls have gone through `submitOnce` since
  session 16 (commit 8fc4ef3): a timed-out request or a dropped connection is a
  `timeout`, sent once. The finding's description (SDK timeout -> retryable
  `transport` -> `RunContext.paid` retries) is the code before that commit.
  One gap remained and is now closed: an answered 500, 502 or proxy 52x (e.g.
  524) still counted as "answered" and was sent again, although such a status
  can come after the provider did the work. Now only 408, 429 and 503, which
  say the request was not taken on, and a connection that was never made stay
  `transport` (`declinedUnprocessed` in `src/providers/openrouter/gateway.ts`);
  every other 5xx on a paid submission (LLM, STT, image, video, speech) is a
  `timeout`. SPEC 8, "A paid request is sent once", ranks above the general
  "5xx are retried" for a request that may have been accepted. Downloads and
  polls of an existing job still retry on any 5xx. (8, 10)
- **NOTE, standalone `runFinalQc`: unchanged**, as decided in session 16: the
  locked `FinalQcInput` has no run directory or cap; the doc comment in
  `src/index.ts` states it is an inspection entry point with bounded cost.
  (9, 10)
