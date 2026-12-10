# Development harness

The system in which a coding agent implements `SPEC.md` without a person in the
loop. The product pipeline (idea to video) is one system; this is the other.

## One command

```bash
AGENT_CMD=claude npm run agent:build
```

```text
person      writes SPEC.md, the contract types, the fake providers and the
            acceptance tests; reviews them; locks them with a git tag (contract-v10 now)
               |
runner      preflight: clean tree, tag present, protected files match the tag
               |
               v
        +--> verify -----------------> every criterion met? --yes--> reviewer
        |      (the only judge)              | no                  (other vendor,
        |                                    v                      read-only)
        |    agent session: clean context, sandbox, turn/spend/time caps    |
        |      |                                                     approve | changes
        |      v                                                        |       v
        |    inspect: tag moved? history rewritten? protected files     |   one fix session
        |    changed? ran outside the sandbox?  -> discard the session  |       |
        |      |                                                        v       v
        +------+   stop when: done | 3 sessions with no new criterion | session cap
                                                                    report
```

Exit codes: 0 every criterion met, 1 stalled, 2 cannot start, 3 session cap
reached, 4 the agent could not run. Like the product pipeline, the runner
either finishes or stops with a report; it does not loop forever and it does
not hand over something weaker.

## The principle: the agent never grades itself

| Question | Who answers | From what |
|----------|-------------|-----------|
| Is a criterion met? | `harness/verify.ts` | Test results. The agent's own summary is recorded and never used |
| Did the session behave? | `harness/run.ts` | git: tag, branch, history, protected paths |
| When to stop? | `harness/run.ts` | Criteria count across sessions, session cap |
| Is the result any good beyond the tests? | Codex, read-only | The code against `SPEC.md` |
| What happened? | `harness/run.ts` | Its own log; `REPORT.md` is generated, not written by an agent |

## What an agent session cannot do, and what stops it

| It cannot | Because |
|-----------|---------|
| Edit the spec, the contract types, the tests, the fakes, the gate or CI | Guard hook refuses the file tools; the OS sandbox makes those paths read-only for every process; the runner compares them with the tag after the session and discards the session if they differ; CI repeats the comparison |
| Move the contract tag or rewrite history | Sandbox denies writes to `.git/refs/tags`; the runner checks the tag and that the old HEAD is an ancestor of the new one |
| Spend money on generation | No API key in its environment; `.env` is unreadable (hook, permission rule, sandbox); the network is closed except the package registry and documentation |
| Publish | Environment built from nothing: no GitHub token, git credential helpers disabled; `git push` refused by the hook |
| Pass by suppressing checks | The gate fails on `@ts-ignore`, `biome-ignore` and the like under `src/` |
| Pass by weakening the gate's commands | The gate calls the tools directly, not through `package.json` scripts |
| Run forever | Caps on turns, estimated spend and wall-clock time per session; cap on sessions; stall detection |
| See the owner's private notes | Claude Code's auto-memory is turned off for sessions; user-level plugins, skills and MCP servers are not loaded |

The limits are in `harness/session.ts`. None of them relies on the agent
choosing to comply.

## Files

| Path | What |
|------|------|
| `harness/verify.ts` | The gate: `npm run verify` |
| `harness/run.ts` | The runner: `npm run agent:build` |
| `harness/session.ts` | How a session is started and confined |
| `harness/guard.mjs` | PreToolUse hook: blocks and explains |
| `harness/protected.json`, `harness/contract.ts` | What is locked, and the check against the tag |
| `harness/architecture.ts` | Layout rules of `SPEC.md` section 12 |
| `harness/prompts/` | What the implementing agent and the reviewer are told |
| `harness/briefs/` | Notes from the owner for one run, passed with `--brief` |
| `harness-log/` | Written by the runner: `LOG.md`, `STATUS.md`, `REPORT.md`, `review.md`, and under `sessions/` every transcript, the prompt and the settings each session ran with, and the gate's output after it |
| `agent-notes/` | Written by the agent: progress for the next session, decisions, questions about the contract |

## Changing the contract

An agent that thinks a locked file is wrong writes to
`agent-notes/CONTRACT-ISSUES.md` and carries on. A person reads it, edits the
contract, creates the next tag and updates `harness/protected.json` in the same
commit. The live spike against OpenRouter will do exactly this for `SPEC.md`,
section 11.

## When a person finds something

A person who reads the result does not patch the code. The finding goes back
in through the contract, in the strongest form it can take:

| The finding | Becomes | Why |
|-------------|---------|-----|
| Behaviour the fake providers can show | An acceptance criterion | The gate then holds it for every later session |
| Behaviour they cannot show (the real gateway, a hung process) | A rule in `SPEC.md`, with a unit test asked for in a brief | The reviewer has a sentence to hold the code against |
| Anything smaller | A line in a brief | It reaches the agent once and is on record |
| What a live call showed | A change to the fake provider, so that it refuses or returns the same, and a criterion on top | The agent never has a key; the fakes are the only providers it meets |

A brief is a Markdown file under `harness/briefs/`, locked by the tag like the
rest of the contract, and added to the prompt of every session of a run with
`npm run agent:build -- --brief harness/briefs/<file>.md`. The runner refuses
a brief that is not part of the tag. Contract v3 was made this way, from a
line-by-line read of the first implementation: three criteria (AC-19 to AC-21),
two rules in section 8 of `SPEC.md`, and `harness/briefs/01-owner-review.md`.

Contract v4 came from the first calls with a real key (2026-12-10). The
implementation met 21 of 21 criteria and could not have made a video: the
fakes accepted three requests the real providers refuse. Section 11 of
`SPEC.md` now records what was seen, the fakes copy it, three limits were
measured again on real output, and `harness/briefs/02-live-spike.md` covers
the gateway, which no fake can check.

Contract v5 is one number. A new case in AC-06 could not pass under the rule
SPEC v0.5 itself states: the fake take it used died away too fast. The agent
implemented the rule as written, wrote the arithmetic into
`agent-notes/CONTRACT-ISSUES.md`, and left the test red; the runner stopped
after three sessions with no new criterion. The fake's decay was lengthened
and the fakes' own tests now cover that case.

Contract v6 came from a person watching the videos. Eight live runs had passed
every gate; in one a man spoke in a woman's voice, because the rule for a
rejected take was "use the other voice" and there were only two. The script
model now names a kind of voice instead of a voice, the configuration has a
pair of voices for each kind, and AC-23 replays the case that went wrong.

Contract v7 came from the same person listening. The first shot was silent;
four ways to fill it were built by hand from live output for a few cents each,
listened to, and one was chosen: the scene's own sound, looped under the
second shot. Before the tag, a reference bed was built by the rules of the
spec from the fakes' output and every new assertion was checked against it
with numbers, which is the step whose absence cost three idle sessions in v4.

## What was checked, and how

Checked on 2026-12-09 with Claude Code 2.1.334 on macOS, in headless sessions
started with the flags in `harness/session.ts`:

- The guard hook refused an edit of `SPEC.md`, `git push` and reading `.env`,
  and let ordinary work through.
- With the sandbox on, appending to `SPEC.md` from the shell and from a Node
  script both failed with "operation not permitted"; `example.com` was
  unreachable and `openrouter.ai` reachable; `npm run verify -- --contract-only`
  passed inside the sandbox.
- With auto-memory disabled the session reported no project memory in context;
  without it, it listed the owner's notes.
- The turn cap ended a session with `error_max_turns`.
- A real session started through `harness/session.ts` edited a file, committed
  it and ran the fakes' tests inside the sandbox; its writes to `harness/` and
  to the contract tag's ref failed with "operation not permitted".
- The runner's loop was exercised in a scratch clone with a stand-in agent: a
  stall, work left uncommitted, an edit of `SPEC.md`, an edit of a test, a moved
  tag, rewritten history, a tampered log, a session outside the sandbox and a
  crash each ended the way the diagram says.

- The reviewer, started with the runner's flags: Codex read a file, could not
  create one ("the filesystem is read-only"), and its last line was parsed as
  the verdict. A review with no verdict (the first attempt stopped at an expired
  sign-in) is treated as "could not run": no fix session is started on it, the
  report says so, and `npm run agent:build -- --review-only` runs it later.

The first run (contract v1, 2026-12-09) took the implementation from 0 to 18
of 18 criteria in one session of 17 minutes; Codex then asked for two changes
and one fix session answered them. `harness-log/LOG.md` on the agent's branch
lists every session.

## Known limits

- The acceptance tests and the implementation are written by models of the same
  family, in separate sessions. Shared blind spots are possible. The checks
  against that are a person's review of the tests before the lock and a
  reviewer from another vendor after.
- A test can be wrong or impossible to satisfy. That is what
  `agent-notes/CONTRACT-ISSUES.md` is for; the runner reports a stall rather
  than letting the agent edit the test. It happened once: AC-15 could not pass
  inside the session sandbox, the agent reported it, and contract v2 fixed the
  test.
- The reviewer is a subscription like any other and can run out. On 2026-12-10
  Codex hit its usage limit a few seconds into a review. The runner then read
  the review file left by the previous run, took its verdict for the new one,
  and started a fix session on findings about code that had since changed. The
  agent noticed and said so in its notes. Contract v8 removes the old review
  before asking for a new one, so a reviewer that stops is "could not run" and
  nothing else. The implementation of that day's last change (scene sound) has
  not been read by another vendor's model.
- A green gate is not a finished product. The first implementation met every
  criterion while its resume command did nothing after a failed gate, because
  no criterion asked. Reading the code found that; the gate could not.
- The fakes are a model of the providers, and were wrong where nobody had
  looked. Only a live call finds that. Each live finding is turned into fake
  behaviour, so the same mistake cannot pass the gate twice; a new kind of
  mistake still can.
- The OpenRouter adapters cannot be verified offline. The agent writes them
  from the documentation; the live criteria (AC-L1 to AC-L4) are run by a
  person with a key. This is the largest gap in the autonomy.
- The sandbox is Claude Code's (Seatbelt on macOS, also Linux). The runner
  refuses to keep a session that did not report running inside it.
- Spend figures are Claude Code's estimates at list prices.
