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
