# Contract issues

Problems the implementing agent found in locked files (the spec, the contract
types, the acceptance tests, the fakes). An agent cannot change those files; a
person reads this list and decides.

Each entry: the file and line, what is wrong, why, and what the agent did
instead.

- **`test/acceptance/ac-15-preflight.test.ts`, the command-line case (about
  line 85).** The child process gets an environment of `PATH`, `HOME` and the two
  `IDEA_TO_VIDEO_*` variables only, with no `TMPDIR`. tsx then caches its
  transforms under `/tmp/tsx-<uid>`. Inside the agent session's sandbox `/tmp` is
  not writable, so the child dies with `EPERM: mkdir '/tmp/tsx-501'` before
  `src/cli.ts` runs, and the test fails in-session whatever the CLI does. Run by
  hand with `TMPDIR` set, the CLI exits 2, names `OPENROUTER_API_KEY` and makes
  no network attempt. The runner's own `verify` runs outside the session
  sandbox, where `/tmp` is writable, so the criterion should pass there.
  Suggested fix: pass `TMPDIR: process.env.TMPDIR ?? tmpdir()` to the child.
  The agent changed nothing.

- **Update, session 5:** the AC-15 command-line case now passes inside the
  session sandbox too (contract v2 fixed the test). Nothing open.

- **Session 8: `test/acceptance/ac-06-truncation.test.ts`, first case ("accepts
  a complete take with next to no silence after its last word", scenario
  `takes: { rest: { tailSilenceSec: 0 } }`) contradicts SPEC 7.1 and the
  limits.** SPEC 7.1: "The last 60 ms of the raw take are at least 9 dB quieter
  (RMS) than the take as a whole" (`LIMITS.truncationWindowSec = 0.06`,
  `truncationMinDropDb = 9`). The fake ends a take with a linear 80 ms decay
  (`DECAY_SEC` in `test/fakes/audio.ts`). With no silence after it, the last
  60 ms are the last three quarters of that decay, whose RMS is
  0.75/sqrt(3) = 0.43 of full level: a drop of 7.3 dB. Measured with the
  contract's own helper `endDropDb` in `test/support/media.ts`: **7.07 dB** for
  `tailSilenceSec: 0`, 16.2 dB for the default 0.03 s, -0.09 dB for `cutOff`.
  So the take the test calls complete fails the gate as SPEC defines it, and the
  pipeline makes three takes and exits 1. The other two AC-06 cases and
  `fakes.test.ts` (which uses the default 0.03 s tail) agree with the SPEC.
  The agent implemented SPEC 7.1 as written (`endDropDb` in `src/core/media.ts`,
  the same measure as the test helper) and did not tune the measure to this
  scenario. Possible fixes, for a person to choose: a longer decay in the fake
  (about 120 ms or more puts the 60 ms window under -9 dB), a shorter window, or
  a lower limit (the spike measured complete takes at 11 to 74 dB and cut takes
  under 8 dB, so 7 dB would sit inside the gap no longer). AC-06 stays unmet
  until then; every other criterion passes.

- **Update, session 9:** still open; contract v4 unchanged. Re-checked: with
  `tailSilenceSec: 0` the RMS drop over the last 60 ms is bounded by 7.3 dB
  for any RMS reference, so the case cannot pass under SPEC 7.1 without a
  change to the fake, the window or the limit.

- **Update, session 10:** still open; contract v4 unchanged (last contract
  commit b43a5c6). Same finding, re-derived independently.

- **Update, session 11:** still open; contract v4 unchanged (b43a5c6).

## Session 13: no rejection reason for too many sentences

`src/contracts/api.ts:12`, `IdeaRejection`, and `src/contracts/policy.ts`,
`LIMITS`. SPEC R1 limits an idea to 1 to 3 sentences, but section 3's input
rules do not list it, `IdeaRejection` has no reason for it and `LIMITS` has no
number for it. The implementation rejects four or more sentences with reason
`too_long` and a local constant of 3 (`src/core/text.ts`). A person may want a
`too_many_sentences` reason, a `LIMITS.ideaMaxSentences` entry and a line in
section 3 that says how sentences are counted (in particular, that the quoted
line is not counted). Low priority: the behaviour is right either way.
