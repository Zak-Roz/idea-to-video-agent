# Idea-to-video agent

One command turns a short idea into a vertical video of 8 to 30 seconds in which a character says one line on camera, word for word.

The task this was built for is graded on the harness: how the system gets the work done without a person. So the repository holds two systems, and this page covers both: the product (idea to video) and the harness in which a coding agent wrote the product from a locked contract.

## Quick start

You need Node 22.9 or newer, ffmpeg 6 or newer on `PATH`, and one OpenRouter key.

```bash
npm ci
cp .env.example .env    # put OPENROUTER_API_KEY in it; .env is git-ignored
npm run generate -- 'A lighthouse keeper warns a late sailor over the radio. She says "Meet me at the old lighthouse before midnight"'
```

On success it prints three lines:

```text
Video: <repo>/runs/<runId>/final.mp4
Duration: 9.2 s
Cost: 0.375 USD
```

A run costs about 0.50 USD and takes four to five minutes (live evaluation below). Everything a run made is in `runs/<runId>/`: `final.mp4`, `manifest.json` (every stage, attempt, gate and cost), `events.jsonl`, and the takes, keyframes and clips it was built from.

Every model is reached through OpenRouter with that one key. The model slugs are in `src/config/models.ts`.

### In the browser

```bash
npm run ui    # then open http://127.0.0.1:4173
```

The same pipeline with a page in front of it. Write an idea and watch the run stage by stage: each gate's verdict as it is given, the cost so far, then the finished video. Every past run opens with what it was built from (keyframes, clips, takes, scene sound), and a run that stopped at a check can be resumed from its page.

Without a key the console still opens the two samples below as full runs, and the harness record: criteria, sessions and the live evaluation. It listens on `127.0.0.1` only and starts the same `generate` command as above, one run at a time.

### Options

| Option | What it does |
|--------|--------------|
| `--max-cost <usd>` | Stops the run before a call that would take the spend over this. Default 3 |
| `--quality draft\|final` | `draft` (default) asks each video model for its lowest resolution. The final file is 720 x 1280 either way |
| `--fresh` | Takes nothing from the cache: every call is made and paid again |
| `--no-sound` | Leaves out the scene sound; the first shot is then silent |
| `--resume <runId>` | Continues a run that crashed, failed a gate or hit the cost cap. Takes no idea |

| Exit code | Meaning |
|-----------|---------|
| 0 | Video produced and every hard gate passed |
| 1 | A hard gate still failed after all retries and fallbacks |
| 2 | Invalid input or environment (bad idea, missing key, missing ffmpeg, unknown model or voice) |
| 3 | The cost cap would be exceeded |

The idea is English text of at most 600 characters and one to three sentences. One quoted span (`"…"`, `“…”` or `«…»`) is the line, 1 to 45 words; with no quoted span the script step writes the line; two quoted spans are rejected.

## Samples

Two finished runs, each made by one invocation on 2026-12-10, with the scene's own sound under the film. `final.mp4` in each folder is the video. Next to it are the run's report, its event log, the keyframes, the take and the scene sound, so the console can show the run step by step; the two clips are left out to keep the repository small.

| Folder | The idea | The line | Length | Cost |
|--------|----------|----------|--------|------|
| `samples/cafe-line-given/` | An exhausted waitress in a crowded, noisy cafe stops at a table during the morning rush and looks straight at a customer. She says "We ran out of oat milk an hour ago, so today you are getting the real thing" | Given in the idea, spoken word for word | 9.5 s | 0.46 USD |
| `samples/detective-line-written/` | A detective searches a rainy alley at night for a stolen necklace and then finds it in her own coat pocket. | Written by the script step: "Three hours I searched this miserable alley, and it was in my own pocket the whole time." | 9.1 s | 0.46 USD |

## How it works

| # | Stage | Produces | Gate |
|---|-------|----------|------|
| 1 | intake | the idea, and the line when it was quoted | input rules; key, ffmpeg, models and voices exist |
| 2 | script | character, setting, two shots; the line when none was given | schema, pronunciation lint |
| 3 | speech | one take of the line | heard word for word by two of three recognizers; not cut off; fits in 30 s |
| 4 | keyframes | one image per shot | size; a vision judge: one person, no text, face visible |
| 5 | shots | a talking clip driven by the take, and an establishing clip | duration, black and frozen frames, lips move |
| 6 | assemble | `final.mp4`: establishing shot, then the dialogue shot, scene sound under both | none (deterministic) |
| 7 | final-qc | a report on the finished file | format, duration, loudness, the line word for word, speech inside its shot |
| 8 | report | `manifest.json` | none |

What makes the result trustworthy:

- **The line is never passed through a model.** It is fixed once, hashed, and the text sent to the speech model is checked byte for byte against it. No model output schema has a field that could carry it.
- **Two of three recognizers must hear the line word for word**, first in the take, before any video is paid for, and again in the finished file.
- **Cheap artifacts are checked before expensive ones are made.** Speech and keyframes must pass before a clip is generated.
- **Every paid call goes through a cost cap and a cache.** A replayed or resumed run does not pay twice, and a paid request is never sent twice because its answer was lost.
- **A run that cannot show the result is right stops with a report.** It never delivers a weaker video, and `--resume` gives the failed stage new attempts.
- **Scene sound is decoration.** If recognizers hear words in it, or the final check fails with it, the film is rebuilt without it; it can never fail a run.

## How it was built: the harness

Nobody wrote or edited the implementation by hand. A person wrote the contract; an agent wrote the code against it in unattended sessions; a runner decided what was done.

- **The contract** is `SPEC.md`, the types and limits in `src/contracts/`, the acceptance criteria as tests in `test/acceptance/`, and the fake providers in `test/fakes/`. It is locked by a git tag named in `harness/protected.json`.
- **The gate** is `npm run verify`: contract lock, typecheck, lint, architecture rules, the fakes' own tests, unit tests, and the acceptance criteria one by one. It needs no key and no network. CI runs it on every push and pull request.
- **The runner** is `npm run agent:build`. It starts an agent session with a clean context, lets it work, runs the gate itself, and starts the next session until every criterion is met, progress stalls, or a session cap is hit. The agent never grades itself.
- **A session is confined.** It cannot edit the contract, move the tag, rewrite history, reach a paid API or publish: a guard hook, an OS sandbox and a check against the tag after every session each enforce that. A session that breaks a rule is thrown away.
- **A reviewer model from another vendor** then reads the code read-only against the spec, and the agent gets one session to answer its blocking findings.
- **A person's findings go back in through the contract**: as an acceptance criterion, a rule in the spec, or a brief under `harness/briefs/`. Never as a hand patch.

Each contract version records what forced it:

| Contract | Came from | What changed |
|----------|-----------|--------------|
| v1 | The contract as first locked | First build: 0 to 18 criteria in one session of 17 minutes |
| v2 | The agent's report | A test that could not pass inside the session sandbox |
| v3 | A person reading all of the code | `--resume` after a failure did nothing; a failed run could not be repeated; a judge failure cost a new clip |
| v4 | The first calls with a real key | The fakes accepted three requests the real providers refuse; three limits were measured again on real output |
| v5 | The agent's report | A new test contradicted the spec; the agent reported the arithmetic and left it red |
| v6 | A person watching the videos | A man spoke in a woman's voice; the script now names a kind of voice |
| v7 | A person listening | The first shot was silent; it now carries the scene's own sound |
| v8 | Using the runner | A review left over from an earlier run could be read as a new one; the runner now removes it first |
| v9, v10 | Publishing the log | Stored logs no longer name the machine's paths or its account |

Where to look: `harness/README.md` (how the harness works and what was checked), `harness-log/REPORT.md` and `harness-log/LOG.md` (what the runner recorded: 20 sessions, 95 minutes), `harness-log/sessions/` (the transcript and prompt of every session and the gate's output after it), `agent-notes/` (the agent's own progress, decisions and contract issues).

## Results

- **Offline gate:** 24 of 24 acceptance criteria, plus typecheck, lint, architecture rules and unit tests.
- **Live evaluation, 2026-12-10:** six ideas out of six ended in a video that passed every hard gate at the first invocation, three with the line given and three with the line written by the script step. 0.51 USD and 276 seconds per video; 3.07 USD in total. Attempts per stage: speech 1.5, every other stage one per item. The numbers are in `evals/results/2026-12-10T10-32-39-900Z.json`.

To run the evaluation again (it spends money; each run is capped at 1.50 USD and the whole set at 5 USD):

```bash
npm run eval:live -- --dry-run    # list the set, spend nothing
npm run eval:live -- --free       # only the four ideas that must be rejected; no paid call
npm run eval:live                 # the whole set of ten ideas
```

## Layout

| Path | Owner | What |
|------|-------|------|
| `SPEC.md`, `AGENTS.md`, `src/contracts/` | locked contract | What to build, and the types, schemas and limits to build it against |
| `test/acceptance/`, `test/fakes/`, `test/support/` | locked contract | The criteria as tests, and the fake providers they run on |
| `harness/`, `.github/`, `tsconfig.json`, `biome.json`, `vitest.config.ts` | locked contract | The gate, the runner, the session sandbox, the briefs, CI |
| `src/` (except `src/contracts/`), `test/unit/` | the agent | The implementation and its own tests |
| `agent-notes/` | the agent | Progress, decisions, contract issues |
| `harness-log/` | the runner | Session log, status, report, transcripts |
| `scripts/`, `evals/` | the owner | The live evaluation, its golden set and its results |
| `scripts/ui.ts`, `ui/` | the owner | The console in the browser. It knows the pipeline only through its command line and the files a run writes |
| `samples/` | the owner | Two finished runs |

## Known limits

- The lip check shows that the mouth moves while the line is spoken, not that it is in sync.
- Pronunciation is judged by a model listening to the take, not by comparing phonemes.
- Nothing checks that a prop or a detail stays the same between the two shots.
- One gateway. If OpenRouter or one of its providers is down, there is no second route.
- The live criteria, and the final look and listen, are a person's job. Two things were found that way and by no gate: a voice that did not suit the character, and a silent first shot.
- The evaluation set is small: six paid ideas, run once. It shows the pipeline works, not how often it fails.
- After a resume, the manifest lists the attempts replayed from the cache a second time.

`SPEC.md` is the contract in full. `NOTE.md` holds the written answers to the task.
