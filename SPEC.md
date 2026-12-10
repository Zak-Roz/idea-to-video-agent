# SPEC: idea-to-video agent (PoC)

Status: v0.7, 2026-12-10. Section 11 is what a live spike with a real key
showed. The whole document is the contract the implementation is tested
against.

v0.2 turned the acceptance criteria into executable tests. Doing that exposed
gaps and ambiguities in v0.1; each change is marked "(v0.2)".

v0.3 follows the first implementation: section 12 now describes where retries
live as built, and section 9 lists the media ledger. Changes are marked "(v0.3)".

v0.4 follows a line-by-line read of that implementation by a person. It found
a promise with no test behind it (the resume command printed after a failure
did nothing), a cache rule that made a failed run impossible to repeat, and
places where money could be spent twice. Changes are marked "(v0.4)".

v0.5 follows the live spike of 2026-12-10: one call of every kind against the
real providers, for half a dollar. Three requests the implementation made were
refused, and three limits of this document turned out to be ones no real
output could meet. The guesses are replaced by what was seen, and the fake
providers now behave as the real ones did. Changes are marked "(v0.5)".

v0.6 follows the first time a person watched the results. Eight videos passed
every gate; in one of them a man spoke in a woman's voice. Changes are marked
"(v0.6)".

v0.7 follows what the same person heard: the establishing shot is silent, and
a film that starts in silence feels unfinished. Four ways to fill it were
tried on real output and listened to; the one chosen is the scene's own sound,
made by the video model and carried under the whole film. Changes are marked
"(v0.7)".

## 1. Purpose

One command takes a short idea and produces a vertical video of 8 to 30 seconds
in which a character says one line on camera, word for word. The run is fully
automatic. When the pipeline cannot show that the result meets the
requirements, it stops with a report; it never delivers a weaker video instead.

## 2. Requirements

| ID | Requirement | Source |
|----|-------------|--------|
| R1 | Input is an idea of 1 to 3 sentences of text | Task, part 4 |
| R2 | Output is one video file, 8 to 30 seconds long | Task, part 4 |
| R3 | One command, no manual steps | Task, part 4 |
| R4 | One or two shots joined into the final file | Task, part 4 |
| R5 | Audio is mandatory; the line is spoken verbatim, with no paraphrasing by any model | Task, part 4 |
| R6 | The line may be given in the input or written by the script step; both must work | Holywater clarification, 2026-12-08 |
| R7 | The character speaks the line on camera with lip movement; voice-over may add to it but cannot replace it | Holywater clarification, 2026-12-08 |
| R8 | The line is pronounced correctly, with correct stress | Holywater clarification, 2026-12-08 |
| R9 | English only, for now | Holywater clarification, 2026-12-08 |

## 3. Command line

```bash
npm run generate -- "<idea>" [--max-cost <usd>] [--quality draft|final] [--fresh] [--no-sound]
npm run generate -- --resume <runId> [--max-cost <usd>]
```

On success the command prints the path to `final.mp4`, its duration and the
total cost. On failure it prints the failed gate, the path to the report and
the exact command to resume.

| Exit code | Meaning |
|-----------|---------|
| 0 | Video produced and every hard gate passed |
| 1 | A hard gate still failed after all retries and fallbacks |
| 2 | Invalid input or environment (bad idea, line too long, missing key, missing ffmpeg, unknown model) |
| 3 | The cost cap would be exceeded |

Input rules:

- The idea is non-empty English text of at most 600 characters. An idea with
  letters outside the Latin script is rejected as not English (v0.2).
- A quoted span marks the line. Accepted quotes: `"…"`, `“…”`, `«…»`. Single
  quotes are not delimiters because they collide with apostrophes.
- Zero quoted spans: the script step writes the line (section 6).
- One quoted span: that text is the line.
- More than one quoted span: exit 2 with a message asking for exactly one.
- The line has 1 to 45 words.

`--fresh` starts a run that takes nothing from the artifact cache (section 9).
It cannot be combined with `--resume`: exit 2 (v0.4).

`--no-sound` makes the film without scene sound (section 4): the establishing
shot is then silent, as it was before v0.7.

`--resume <runId>` takes no idea: the run already has one. What it does
depends on how the run ended (v0.4):

| The run ended with | `--resume` |
|--------------------|------------|
| a crash | continues from the last checkpoint |
| exit 1, a failed gate | keeps the finished stages and gives the failed stage new attempts (section 8) |
| exit 3, the cost cap | continues under the cap given with `--max-cost`; with the old cap it stops again before any call |
| exit 0 or exit 2 | changes nothing: the same result is reported and no provider is called |

The environment
variables `IDEA_TO_VIDEO_RUNS_DIR` and `IDEA_TO_VIDEO_CACHE_DIR` override
where runs and the cache are stored (defaults `runs` and `.cache/artifacts`).
The command line is the only code that reads the environment (v0.2).

## 4. Pipeline

| # | Stage | Uses | Produces | Hard gate |
|---|-------|------|----------|-----------|
| 1 | intake | no model | `Brief`, and `Line` when quoted | input rules |
| 2 | script | LLM | `Script`, and `Line` when generated | schema, shot rules, pronunciation lint |
| 3 | speech | TTS, STT | `SpeechTake` | verbatim, truncation, length |
| 4 | keyframes | image model, vision judge | one `Keyframe` per shot | size, face, no text in frame |
| 5 | shots | video models, vision judge | one `ShotClip` per shot | duration, black and frozen frames, lip activity |
| 6 | assemble | ffmpeg | `Timeline`, `final.mp4` | none (deterministic) |
| 7 | final-qc | ffprobe, STT | `QcReport` | format, duration, loudness, verbatim |
| 8 | report | no model | `manifest.json` | none |

Two shots, in this order:

1. `establishing`: silent, 3 to 8 seconds, sets the scene.
2. `dialogue`: the character says the line on camera.

Cheap artifacts are checked before expensive ones are made: the speech take and
the keyframes must pass before any video is generated.

How the dialogue shot is built (v0.5). The talking model is driven by the raw
take, which it fetches itself from the link that came with the take (section
11). It cannot be given the padded take: nothing hosts that file. The lead-in
and the tail are therefore made at assembly. The first frame of the talking
clip is held for the lead-in, the clip plays, and its last frame is held to
the end of the padded take. The sound of the final file is the padded take, so
the dialogue shot lasts exactly as long as the padded take, and the lips move
in step with the words.

Scene sound (v0.7). The establishing clip is asked for with the natural sound
of its scene: rain, a cafe, the sea. That sound becomes a quiet bed under the
whole film, written to `sound/bed.wav`:

- under the establishing shot, the clip's sound as the model made it;
- under the dialogue shot, the steadiest 1.5 s of that sound, repeated with
  crossfades of 0.3 s. A repeat is free, and taking the steadiest stretch
  keeps an event in the sound (a door, a sigh) from coming back every second
  and a half;
- the bed is set to -35 LUFS under the establishing shot and 3.5 dB lower
  under the dialogue shot, fades in over 0.5 s and out over the last 0.8 s.
  The loudness of the final file (section 7.5) is set after the bed is mixed
  in.

Scene sound is decoration. It can never fail a run:

- Before it is used, the clip's sound is given to the recognizers. If two of
  them hear words in it (the third is consulted as in section 7.1), or the
  clip came with no sound, the film is made without a bed. The soft gate
  `sound.no_speech` records `pass` when the bed is used and `warn` when it is
  not.
- If the final check (section 7.5) fails on a film with a bed, the film is
  rebuilt without the bed and checked again.

Tried and not chosen: music from a music model under the whole film (it makes
the film one piece, and is one more model that can sing), the clip's sound
under the establishing shot only (it stops dead at the cut), and a clip
generated as long as the whole film for its sound alone (the most natural, at
a third more per film).

## 5. Artifacts

All artifacts are JSON validated by Zod schemas; media files are referenced by
path and hash, never embedded. Key fields:

```ts
type Line      = { id: string; text: string; sha256: string; source: "quoted" | "generated" };
type Brief     = { runId: string; idea: string; line: Line | null; language: "en" };
type Script    = { logline: string;
                   character: { description: string;
                                voiceKind: "female" | "male"; voice: string };
                   setting: string; style: string;
                   shots: [EstablishingShot, DialogueShot] };
type EstablishingShot = { id: string; kind: "establishing"; action: string; camera: string };
type DialogueShot     = { id: string; kind: "dialogue"; action: string; camera: string;
                          emotion: string; lineId: string };
type MediaRef  = { path: string; sha256: string; bytes: number; model: string;
                   remoteUrl?: string; remoteUrlExpiresAt?: string };
type SpeechTake = { attempt: number; audio: MediaRef; paddedAudio: MediaRef;
                    speechSec: number; paddedSec: number; voice: string;
                    transcripts: { model: string; text: string; words: Word[] }[] };
type Keyframe  = { shotId: string; attempt: number; image: MediaRef; prompt: string };
type ShotClip  = { shotId: string; attempt: number; video: MediaRef; durationSec: number };
type Timeline  = { width: 720; height: 1280; fps: 30;
                   clips: { shotId: string; src: string; startSec: number; durationSec: number }[];
                   audio: { src: string; startSec: number }[] };
type GateResult = { gate: string; stage: string; attempt: number; hard: boolean;
                    verdict: "pass" | "fail" | "warn"; details: string; evidence: string[] };
type CostEntry = { stage: string; model: string; usd: number; source: "reported" | "estimated" };
type Manifest  = { runId: string; status: "passed" | "failed" | "invalid_input" | "budget_exceeded";
                   idea: string; line: Line | null; models: Record<string, string>;
                   stages: { name: string; attempts: number; durationMs: number; gates: GateResult[] }[];
                   artifacts: MediaRef[]; cost: { totalUsd: number; entries: CostEntry[] };
                   final?: { path: string; durationSec: number };
                   failure?: { stage: string; gate: string; message: string; resumeCommand: string } };
```

The executable form of these types, and of the events and the QC report, is
`src/contracts/artifacts.ts`; where the two differ, the code is right. Details
fixed in v0.2:

- Paths in artifacts are relative to the run directory.
- A `GateResult` is written once per evaluation of a gate (per attempt, and per
  shot where the gate judges one shot, in which case it carries `shotId`). Gate
  names are a fixed list, `GATE_NAMES`.
- `Manifest.artifacts` lists every media file of the run, `final.mp4` included.
- `Manifest.failure.gate` is null when no gate is involved (the cost cap), and
  `resumeCommand` is null when resuming cannot help (invalid input).
- `Timeline.audio` has one entry: the padded take, starting where the dialogue
  shot starts.
- `SpeechTake.audio` carries the take's link in `remoteUrl` and
  `remoteUrlExpiresAt` (v0.5).

## 6. The line

The line is the one thing no model may change.

- It is created once, at intake (quoted) or at the script stage (generated),
  written to `line.json`, and never rewritten.
- In quoted mode no model output schema has a field that could carry line
  text. Models may read the line; they refer to it only by `lineId`.
- In generated mode the script schema has one `line` field. Its value is frozen
  the moment the script passes its gate.
- The text sent to TTS is byte-identical to `Line.text`. The pipeline asserts
  that its SHA-256 equals `Line.sha256` and records the check.
- A generated line has 6 to 20 words and must pass the pronunciation lint with
  no findings.

Pronunciation lint (deterministic, runs on the line text):

- digits and symbols such as `%`, `$`, `&`;
- all-caps abbreviations;
- words from a bundled list of English heteronyms whose stress or sound depends
  on meaning (`record`, `present`, `lead`, `read`, `live`, `content`, ...).

For a generated line any finding sends the script back for regeneration with
the findings attached. For a quoted line the text is never changed; findings
are recorded as warnings (gate `script.lint`, verdict `warn`) and passed to
the pronunciation judge.

## 7. Gates

Hard gates block the run. Soft checks are recorded and may trigger one retry,
but never fail the run on their own.

### 7.1 Speech (hard)

- **Verbatim.** The take is transcribed by two independent recognizers, with no
  prompt, hint or key terms. Reference and transcript go through the same
  normalizer: NFKC, lower case, apostrophes unified to `'`, hyphens and dashes
  to spaces, other punctuation removed, integers to words, whitespace
  collapsed. The take passes when both token sequences equal the reference
  exactly. When exactly one of the two matches, a third recognizer is consulted
  and two exact matches out of three pass; when neither matches, the third is
  not called, because two of three can no longer be reached (v0.2).
  Contractions are not expanded: `don't` and `do not` are different.
- **Sound notes.** Recognizers describe sounds that are not speech:
  `[gentle music]`, `*sigh*`, `(laughs)`, `♪`. Such a note is not a word.
  Before a transcript is compared, text in square or round brackets or
  between asterisks is removed from it, and so is any word with no letter or
  digit; the same words are removed from the recognizer's word timings. The
  line itself is never changed by this rule. Words a recognizer makes up for a
  sound are another matter and are caught: on scene sound alone one of the
  three wrote "Bye." and "I'm sorry.", which is why no single recognizer
  decides anything (v0.7).
- **Truncation.** The last 60 ms of the raw take are at least 9 dB quieter
  (RMS) than the take as a whole. v0.4 asked for 0.15 s of silence after the
  last word; real takes have 0.03 s, so every one of them would have failed. A
  complete take ends quiet all the same, because a spoken word dies away, and
  a take cut inside a word does not: nine real takes dropped 11 to 74 dB, the
  same takes cut inside a word less than 8 dB. A take cut in a pause between
  words also ends quiet; it is missing words, and the verbatim gate catches it
  (v0.5).
- **Length.** The padded take (0.3 s lead-in, raw take, 0.5 s tail) is at most
  26 s. A longer take means the line cannot fit in 30 s: exit 2, with no new
  take, since the same words would be just as long (v0.2).

### 7.2 Pronunciation (soft)

An audio-capable model listens to the take with the line text and the lint
warnings and answers yes, no or unsure to "is any word mispronounced or
stressed wrongly?". `no` passes, `unsure` is recorded as a warning, and `yes`
triggers one new take. The answer is recorded in every case.

Known limit: this does not reliably verify stress. A production version would
compare recognized phonemes with dictionary pronunciations and sample takes for
human review.

### 7.3 Keyframes (hard)

- Deterministic: image is 9:16 within 5% and at least 720 x 1280. This runs
  first; an image that fails it is not sent to the judge (v0.2). The real
  model returns 768 x 1376, which is 0.8% off; v0.4 allowed 1% (v0.5).
- Vision judge, binary questions, a different model family from the one that
  generated the image: exactly one person is the clear subject; no rendered
  text, captions, watermark or interface; matches the character and setting;
  no obvious anatomical defects. For the dialogue keyframe also: the face is
  fully visible, roughly frontal, mouth closed.
- Any `no` fails. `unsure` fails on the two face questions (fully visible,
  roughly frontal) and warns on the rest.
- The mouth question only warns, whatever the answer (v0.7). v0.6 failed the
  keyframe on it, and a live run ended there: three good portraits of a
  smiling woman, lips slightly parted, were thrown away one after another. A
  talking model does not need a closed mouth to start from.

### 7.4 Shot clips (hard)

- Both clips: a video stream exists, aspect ratio 9:16 within 5%, no black
  segment longer than 0.5 s, the clip is not frozen from start to end. Real
  clips are 400 x 736 (3.4% off), 478 x 856 and 1072 x 1920; the final file is
  exact whatever the clips were (v0.5).
- A provider's file may hold its streams in any order and may carry a still
  image as a second video stream. The clip is the video stream that is not an
  attached picture (v0.5).
- Establishing clip: duration within 0.5 s of the request.
- Dialogue clip: duration at least the raw take minus 0.25 s; no freeze
  longer than 1.0 s inside the speech interval. The talking models leave out
  the quiet end of the audio, up to 0.15 s of it (v0.5).
- **Lip activity.** Frames sampled at 8 fps or more inside the speech interval
  go to the vision judge: is the same person's face visible throughout, and
  does the mouth shape clearly change between frames? `no` fails. `unsure` gets
  one denser re-check and then fails.

Known limit: this proves the character is talking, not that the lip movement
is well synchronized. A production version would add a sync metric.

### 7.5 Final file (hard)

- Container mp4; one H.264 video stream, yuv420p, 720 x 1280, 30 fps; one AAC
  audio stream; audio and video durations differ by at most 0.1 s.
- Duration is between 8.0 and 30.0 s.
- Integrated loudness is -14 LUFS within 1.5; true peak at most -1 dBTP.
- The final audio track passes the verbatim rule of 7.1, with the same
  recognizers and the same two-of-three tie-break. v0.1 asked for both
  recognizers here, which would fail a run that 7.1 had already accepted
  (v0.2). This also proves there is no stray speech elsewhere.
- The recognized speech lies inside the dialogue shot's interval, within 0.1 s.

### 7.6 A judge that gives no verdict (v0.4)

A judge call can fail with a `ProviderError`, or return an answer that does
not match its schema. Neither says anything about the artifact that was being
judged, so neither is a reason to make that artifact again: a new clip costs
far more than a new question.

- The same artifact is put to the judge again, at most 3 asks for one verdict
  (`ATTEMPTS.judgeAsks`). Transport retries inside a call are not asks.
- An answer that does not match its schema is never stored in the artifact
  cache, so a later ask is a new call and not a replay of the bad answer.
- Hard judges (keyframes, lip activity): with no verdict after the last ask
  the gate fails, no replacement is generated, and the run ends with exit 1.
  The artifact is still in the cache, so `--resume`, or the same idea run
  again, pays only for the judge.
- Soft judge (pronunciation): no verdict is recorded as a warning and the take
  is kept.

## 8. Failure policy

| Stage | Attempts | What changes between attempts | Fallback | When exhausted |
|-------|----------|-------------------------------|----------|----------------|
| script | 3 | gate findings are fed back | none | exit 1 |
| speech | 3 | new take; the third attempt uses the other voice of the same kind | none | exit 1 |
| keyframes | 3 per shot | judge findings are fed back | none | exit 1 |
| dialogue clip | 2 on primary, 1 on fallback | new generation | second audio-driven model | exit 1 |
| establishing clip | 2 on primary, 1 on fallback | new generation | second video model | exit 1 |
| assemble, final-qc | 2 | the film is rebuilt without scene sound | none | exit 1 |

- Transport errors (timeouts, 429, 5xx) are retried up to 3 times per call with
  exponential backoff and jitter, honouring `Retry-After`. They do not count as
  attempts.
- A video job that has not finished in 10 minutes counts as a failed attempt.
- There is no degraded output. In particular the pipeline never falls back to
  voice-over for the line (R7).
- OpenRouter does not fall back between providers for video; the pipeline does
  it explicitly as in the table.
- Providers signal failure with a `ProviderError`. Anything else thrown under
  the pipeline is a crash: it is not counted as an attempt, the run stops, and
  `--resume` continues it (v0.2).
- **Resuming after a failure (v0.4).** `--resume` runs the stage at which the
  run stopped again; the stages before it are not repeated. Whatever that
  stage has already paid for comes back from the artifact cache, so nothing is
  paid twice. After a failed gate the stage is allowed one more full set of
  attempts on top of those it has used, so it makes new generations instead of
  replaying the old ones, and the files and gate results of the earlier
  attempts stay. After the cost cap the stage continues under the new cap.
  The amount spent carries over in both cases.
- **A paid request is sent once (v0.4).** Once a provider has accepted a
  request (a video job exists, a generation has returned a link to its
  result), a failure while waiting for the result or downloading it is retried
  against that same job or link, never by sending the request again. If the
  result still cannot be fetched the attempt fails with a `ProviderError` of
  kind `timeout`, which is not retried as a transport error. Known limit: such
  an attempt is recorded as costing nothing although the provider may have
  charged for the job.
- **The voice suits the character (v0.6).** The script names the kind of
  voice, female or male; it is not shown voice names and does not return one.
  The configuration has two voices of each kind. A set of three speech
  attempts uses the first voice of the kind twice and the second once, and
  every later set does the same. No take is ever made in a voice of the other
  kind. v0.5 had two voices in all, one of each kind, and its third attempt
  took "another voice": a man whose first two takes were rejected got the
  woman's.
- **Tools have a time limit (v0.4).** An ffmpeg or ffprobe process that has
  not finished in 120 s (`LIMITS.toolTimeoutSec`) is killed. That is a crash,
  not a failed gate.
- **A take's link runs out (v0.5).** The link that lets the talking model
  fetch a take works for 24 hours. No clip is asked for with a link that has
  run out or will within 15 minutes (`LIMITS.linkSafetyMarginSec`): the run
  stops with exit 1 and says so, without sending a request that would be
  refused. Known limit: such a run cannot be resumed. The idea is run again,
  which makes a new take.

## 9. State, storage, resume

```
runs/<runId>/
  input.json  line.json  script.json
  speech/take-<n>.<ext>  speech/take-<n>.padded.wav  speech/take-<n>.<model>.json
  keyframes/<shotId>-<n>.<ext>
  clips/<shotId>-<n>.mp4
  sound/bed.wav
  timeline.json  final.mp4  qc.json
  manifest.json  events.jsonl  artifacts.jsonl  checkpoints.sqlite
.cache/artifacts/<sha256>/...
```

- `runId` is a timestamp plus a short hash, for example `20261208-113000-ab12cd`.
- Every remote output is downloaded as soon as it is ready. Signed URLs expire
  and are never the source of truth.
- The graph state holds paths and hashes, never media bytes.
- LangGraph checkpoints go to `checkpoints.sqlite` with `thread_id = runId`.
  `--resume <runId>` continues from the last checkpoint.
- Every paid call goes through an artifact cache keyed by the hash of stage
  name, stage version, model, parameters, attempt number and input hashes. A
  replayed or resumed node hits the cache instead of paying again.
- Without `--fresh`, an identical idea replays the earlier run call for call,
  a failed take included, which is right for a rerun and wrong for a second
  try. With `--fresh` the run reads from the cache only what it has written
  itself: every call is made and paid once more, while a crash and a resume
  inside the run still cost nothing extra. What it writes replaces the older
  entries, so the next identical run replays the fresh one. It is how to get
  an independent second result for the same idea, and what the live
  evaluation uses (v0.4).
- A cached take is only as good as its link. The cache does not return a take
  whose link has run out or will within 15 minutes, so a run always starts
  with a take that a model can fetch. An identical run is therefore free for
  a day, not for ever (v0.5).
- `artifacts.jsonl` is the media ledger: one line per media file, appended
  the moment the file is written, so that the manifest also lists the files of
  a stage that failed afterwards (v0.3).
- `events.jsonl` has one line per event (stage start and end, attempt, gate,
  cost, error) with timestamps and durations. Secrets never appear in it.

Human in the loop: none in this PoC (R3). The failure report is the hand-off
point: it names the failed gate, lists the evidence files and gives the resume
command.

## 10. Cost control

- Every provider call appends a `CostEntry`, taken from the API's reported
  usage when available and otherwise estimated from catalog prices. Estimates
  come from the price lists in the public catalogs, with the prices seen on
  2026-12-10 (section 11) as the fallback (v0.5).
- Before each paid call the pipeline checks that the amount spent plus the
  estimate for the call stays within `--max-cost` (default 3.00 USD). If not,
  it stops with exit 3 and a manifest of status `budget_exceeded`. Calls in
  flight count as spent at their estimate; a call that fails costs nothing
  (v0.2).
- `--quality draft` (default) uses the lowest resolution each video model
  offers; `final` uses 720p or better. Final output is 720 x 1280 either way.
  The pipeline passes the quality to the provider, which knows what each model
  offers: the lowest is 480p for the silent models, 720p for `heygen/avatar-iv`
  and 1080p for its fallback (v0.5).

## 11. Providers and models

One gateway, OpenRouter, one key: `OPENROUTER_API_KEY`. Model slugs live in a
single config module. Defaults:

| Role | Default | Fallback |
|------|---------|----------|
| script | `anthropic/claude-sonnet-5.5` | none |
| vision and audio judge | `google/gemini-3.5-flash` | none |
| speech | `elevenlabs/eleven-v3`; female voices `sarah`, `jessica`; male voices `george`, `brian` | none |
| recognizers | `elevenlabs/scribe-v2`, `openai/whisper-large-v3` | tie-break: `assemblyai/universal-3-6-pro` |
| keyframes | `google/gemini-nano-banana-2.1` | none |
| dialogue clip | `heygen/avatar-iv` | `heygen/heygen-avatar-6-turbo` |
| establishing clip | `x-ai/grok-imagine-video-1.5-lite` | `alibaba/wan-3.0` |

Preflight, before any paid call: the key is present, ffmpeg 6 or newer is on
`PATH`, every configured slug exists in OpenRouter's public catalogs
(`/api/v1/models`, `/videos/models`, `/audio/speech/models`,
`/audio/transcriptions/models`, `/images/models`), and every configured voice
is one the speech model's catalog entry lists (v0.5). A missing slug or voice
is exit 2 naming it.

### What the live spike showed (v0.5)

One call of every kind was made on 2026-12-10. Everything below was seen, not
read; where the implementation of that day did something else, the request
was refused.

- **Speech.** `POST /audio/speech`. `response_format` is `mp3` (44.1 kHz mono)
  or `pcm` (24 kHz, 16-bit mono); `wav` is refused with a 400. A voice is one
  of the lower-case names in the model's catalog entry (`sarah`, `george`,
  `adam`, 18 more). Two requests with the same text give different takes:
  there is no seed. With `output_delivery: "url"` the answer is JSON with a
  signed `url`, `expires_at` (24 hours later) and `media_type`; the URL
  redirects once to the storage host. A take has 0.04 to 0.12 s of silence
  before the first word and about 0.03 s after the last.
  The catalog gives a voice a name and nothing else. Which kind a voice is
  was established by ear: the audio judge called `sarah`, `jessica` and
  `matilda` female and `george`, `brian` and `eric` male (v0.6).
- **Talking clip.** `POST /videos` with the keyframe and the audio as
  `input_references` (`image_url`, `audio_url`). `frame_images` is refused
  ("does not support first_frame frame_images"). The audio must be an HTTPS
  URL: a data URL is refused ("Only HTTPS URLs are allowed"). The image may be
  a data URL. `heygen/avatar-iv` follows the redirect of a signed speech link;
  `heygen/heygen-avatar-6-turbo` refuses it ("the server answered with a
  redirect") and needs the address the redirect leads to. So the link kept
  with a take is that final address. Neither model takes a duration: the clip
  is as long as the audio, minus its quiet end (2.22 s and 2.12 s for a take
  of 2.27 s). The longest audio they accept was not tested.
- **Talking clip, output.** `heygen/avatar-iv` at 9:16 and 720p: 720 x 1280,
  25 fps, H.264 with an AAC track of the audio it was given. The fallback
  offers 1080p and 2K only and takes no aspect ratio: 1072 x 1920, 25 fps,
  with the audio stream before the video stream. All three recognizers heard
  the line word for word in both clips.
- **Silent clip.** `POST /videos` with the keyframe in `frame_images` as
  `first_frame`, `duration` in whole seconds, `generate_audio: false`.
  `x-ai/grok-imagine-video-1.5-lite` at 480p: 400 x 736, 24 fps, 3.04 s for 3,
  with a JPEG thumbnail as a second video stream marked as an attached
  picture. `alibaba/wan-3.0` at 480p: 478 x 856, 30 fps, 3.00 s.
- **Scene sound (v0.7).** With `generate_audio: true` the silent models
  return the clip with an AAC track at the same price. The sound is quiet
  (-37 to -40 LUFS) and mostly even, with an event here and there. Asked for
  a crowded cafe with "no single voice standing out", the model made a murmur
  in which no recognizer found a word. Heard alone, the sound made one
  recognizer write notes (`[background noise]`, `[sighs]`), one write words
  that were not there, and one write nothing. Under a film, all three still
  heard the line word for word.
- **Video jobs.** The submission answers 202 with an `id`. `GET /videos/{id}`
  goes from `pending` to `in_progress` to `completed`; the jobs took 50 to 100
  seconds. The result is read from `GET /videos/{id}/content?index=0` with the
  key. `expires_at` is 24 hours after completion.
- **Recognizers.** `POST /audio/transcriptions` with `response_format:
  "verbose_json"` and `timestamp_granularities: ["word"]` returns word times
  from all three. Whisper puts a space before every word and ends the last
  word early (1.80 s where the other two say 2.20 s).
- **Keyframes.** `aspect_ratio: "9:16"` gives 768 x 1376, as JPEG even when
  PNG is asked for. A reference image (as a data URL in `input_references`)
  keeps the character from one keyframe to the next.
- **Judges.** The vision and audio judge returns the structured answer for an
  image and for an mp3 take.
- **Cost.** Chat, transcription and image responses carry `usage.cost`, and so
  does a finished video job. A speech response carries none: its cost is
  `total_cost` of `GET /generation?id=` with the `X-Generation-Id` header of
  the response.

Prices seen that day, for estimates when the catalog gives none:

| Call | Price |
|------|-------|
| script | 0.009 USD |
| a judge call | 0.005 to 0.008 USD |
| speech | 0.08 USD per 1000 characters |
| a recognizer | less than 0.001 USD |
| a keyframe | 0.042 USD |
| talking clip | 0.05 USD per second, both models |
| silent clip, 480p | 0.02 USD per second plus 0.01 per input image (primary); 0.03 to 0.05 per second (fallback) |

A run that passes at the first attempt costs about 0.40 USD.

The implementing agent must read the live documentation index
(`https://openrouter.ai/docs/llms.txt`) for request formats and must not rely
on remembered API shapes.

## 12. Architecture constraints

- TypeScript in strict mode, ESM, Node 22.9 or newer.
- Orchestration with LangGraph.js: one node per stage and a SQLite
  checkpointer. Conditional edges send a handled failure to the report and a
  failed final check back to assembly. Retries and fallbacks within a stage are
  a loop inside the stage function, with every paid call behind the artifact
  cache, so a node that is replayed after a crash does not pay again. v0.2 asked
  for those retries as graph edges with counters in the state; the
  implementation kept them in the stages, which keeps the graph small and each
  stage testable without it (v0.3).
- Each stage is a plain function from input artifacts to an output artifact
  and is unit-testable without the graph.
- Providers sit behind capability interfaces (`LlmProvider`, `TtsProvider`,
  `SttProvider`, `ImageProvider`, `VideoProvider`) with two implementations:
  OpenRouter and a deterministic fake for offline tests.
- Zod schemas are the single source of truth for artifacts and for structured
  model output.
- ffmpeg and ffprobe are run with argument arrays, never through a shell
  string. User text never reaches a shell.
- The key is read from the environment only and is never logged or written to
  any artifact. Provider error messages can quote it, so everything persisted
  is redacted against the list of secrets the command line passes in (v0.2).
- The contract is code: `src/contracts/` holds the artifact schemas, the
  structured-output schemas, the provider interfaces, the limits and the
  surface `src/index.ts` must export. Layout rules, checked by the gate:
  only `src/graph/` imports LangGraph, only `src/providers/openrouter/`
  imports the OpenRouter SDK, nothing under `src/` imports from outside it,
  and only `src/cli.ts` reads the environment (v0.2).

## 13. Acceptance criteria

Offline criteria run with no network and no key, using the fake providers and
tiny media synthesized by ffmpeg. They are the gate for every change. Each one
is a test file, `test/acceptance/ac-NN-*.test.ts`, and `npm run verify` reports
them one by one. AC-16 is the static part of the same command.

| ID | Criterion | Covers |
|----|-----------|--------|
| AC-01 | Line extraction handles each quote style, no quotes, and rejects more than one quoted span with exit 2 | R1, R6 |
| AC-02 | In quoted mode the text received by the TTS provider is byte-identical to the quoted span, and no model output schema can carry line text | R5 |
| AC-03 | In generated mode the line is frozen after the script gate and a lint finding causes regeneration, at most 3 attempts | R5, R6, R8 |
| AC-04 | The normalizer and comparison pass a table of cases: punctuation, case, apostrophes, numbers; insertions, deletions, substitutions and contraction changes are detected; a recognizer's notes about sounds are not words (v0.7) | R5 |
| AC-05 | Verbatim gate: two exact matches pass; when exactly one of the two matches, the third recognizer is consulted and two of three pass; otherwise a new take; three failed takes end the run with exit 1 and a report | R5 |
| AC-06 | A take that was cut off, ending loud instead of dying away, fails the truncation gate; a complete take with no silence after its last word passes (v0.5) | R5 |
| AC-07 | The establishing duration is planned so the total is within 8 to 30 s, and a take that cannot fit ends with exit 2 | R2 |
| AC-08 | Shot clips: a refused request or a defective clip (black, frozen, wrong aspect, too short) on the primary model leads to a retry, then the fallback, then exit 1, for both shots; transport errors do not use up attempts. `final.mp4` exists only when the lip-activity gate passed | R7 |
| AC-09 | Assembly from clips shaped like the real models' yields an mp4 that passes every deterministic check in 7.5, with the speech starting at the dialogue shot's offset, the shot as long as the padded take, and the picture held only outside the speech (v0.5) | R2, R4, R7 |
| AC-10 | Final QC fails on each of: wrong duration, missing audio, wrong aspect ratio, transcript mismatch | R2, R5 |
| AC-11 | A run interrupted after the speech stage and resumed does not call the providers again for finished stages | R3 |
| AC-12 | A second identical run makes no paid calls | cost |
| AC-13 | Exceeding the cost cap stops the run before the call with exit 3 and status `budget_exceeded` | cost |
| AC-14 | `manifest.json` and `events.jsonl` are schema-valid, list every gate, attempt and cost, and contain no secret | reporting |
| AC-15 | Preflight exits 2 for a missing key, a missing ffmpeg, an unknown model slug and an unknown voice (v0.5) | R3 |
| AC-16 | Typecheck, lint and the architecture rules of section 12 pass | quality |
| AC-17 | Pronunciation check: `yes` triggers exactly one new take, `unsure` only warns, and neither can fail the run (v0.2) | R8 |
| AC-18 | Keyframe gate: an image of the wrong size, or one the judge rejects, is regenerated, at most 3 attempts per shot, then exit 1; no video is made before both keyframes pass (v0.2); an open mouth only warns (v0.7) | R7 |
| AC-19 | `--resume` after a failed gate keeps the finished stages and gives the failed stage new attempts; after the cost cap it continues under a higher cap; nothing is paid twice; on a run that passed it changes nothing (v0.4) | R3, cost |
| AC-20 | `--fresh` pays for every call again although an identical run is cached; the next identical run replays the fresh one; a crash inside a fresh run costs nothing extra (v0.4) | cost |
| AC-21 | A judge that fails or answers outside its schema is asked again about the same artifact; with no verdict a hard gate fails without a replacement being generated, and the pronunciation check only warns (v0.4) | R7, cost |
| AC-22 | The talking model is given the keyframe and the accepted take as an HTTPS link to the same bytes; a take whose link has run out is not taken from the cache and no clip is asked for with it; clips are asked for by quality (v0.5) | R7, cost |
| AC-23 | The script names a kind of voice and no voice; every take of a run, the one that changes voice included, is in a voice of that kind (v0.6) | R7, R8 |
| AC-24 | Scene sound: the establishing clip is asked for with sound; the bed is the clip's sound under the first shot and its steadiest stretch, repeated, under the second; the film has no silent stretch; sound with words in it, a clip with no sound, a failed final check and `--no-sound` each give a film without a bed and never a failed run (v0.7) | R2, R5 |

Live criteria need the key and spend money. They run on request, under the
cost cap.

| ID | Criterion | Covers |
|----|-----------|--------|
| AC-L1 | An idea with a quoted line yields a `final.mp4` that passes every hard gate in one invocation | R1 to R9 |
| AC-L2 | An idea with no quoted line yields the same | R6 |
| AC-L3 | Each passing run costs at most 3 USD at draft quality, and the cost is recorded | cost |
| AC-L4 | A person watches both sample videos and confirms: the line is exact and clearly pronounced, the mouth moves with the speech, no text artifacts | R5, R7, R8 |

`npm run eval:live` runs a small golden set of ideas (`evals/golden.jsonl`) and
writes pass rate, attempts per stage, cost and duration to
`evals/results/<timestamp>.json`, so two versions of the pipeline can be
compared.

v0.1 had no criterion for sections 7.2 and 7.3. A gate with no test can be
left out by an implementing agent without anything turning red, so AC-17 and
AC-18 were added.

The same happened again with `--resume`: v0.3 printed the resume command in
every failure report and had a criterion only for resuming after a crash, so
the first implementation printed the command and did nothing when it was run.
AC-19 closes that. Two rules of section 8 added in v0.4 cannot be exercised
with the fake providers (a paid request is sent once; tools have a time
limit); they are covered by unit tests and by the reviewer.

The live spike showed a third way for a green gate to mean little: the fake
providers accepted what the real ones refuse (audio inside the request, a
`wav` take, a first frame for the talking model). Every offline criterion was
met by an implementation that could not have made one video. In v0.5 the fakes
refuse what the real providers refused and return what they returned (sizes,
frame rates, stream order, a thumbnail stream, takes with no trailing
silence), so the offline criteria now cover those requests too.

And a fourth, which neither the tests nor the live gates could see. The first
live evaluation passed six ideas out of six, and a person watching them heard
a man speak in a woman's voice. No gate asked whether the voice suits the
character, because nobody had thought it could fail. AC-23 holds the rule
that failed; what it cannot hold is the next thing nobody has thought of,
which is why AC-L4 stays a person's job.

## 14. Non-goals

Several characters or lines; languages other than English; music, and sound
other than the scene's own; burned-in captions; transitions; a web interface; cloud storage
and queues; an approval interface for a human reviewer; lip-sync quality
scoring; phoneme-level pronunciation checks; external tracing services.

## 15. Open items

- The longest audio the talking models accept. The spike used a take of 2.3 s;
  a line may be 45 words.
- Whether holding the first and last frame of the talking clip looks right.
  It is the cheapest way to make the lead-in and the tail; a person has to
  watch it (AC-L4).
- The truncation limit of 9 dB rests on nine takes of one speech model.
- Whether the lip-activity check uses a sheet of sampled frames or native video
  input to the judge.
- The choice of the third recognizer; it must not be a model that rewrites
  unclear speech into plausible text.
