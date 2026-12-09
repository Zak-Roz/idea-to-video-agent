# Progress

Kept by the implementing agent, for the next session. Newest entry first.
Each entry: what is done, what is next, what cost time and should not be
rediscovered.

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
