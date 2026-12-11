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

# Owner's review of the first implementation (2026-12-09)

I read every file under `src/` on this branch. The code is in good shape. This
run is about what the reading found. `SPEC.md` is now v0.4; search it for
"(v0.4)" to see everything that changed. Three findings are new acceptance
criteria (AC-19, AC-20, AC-21) and the gate will tell you about them. The rest
is below: the gate cannot see it, so it is on you and on the reviewer.

## 1. A paid request must be sent once (`SPEC.md`, section 8)

`src/providers/openrouter/gateway.ts`: `generateVideo` submits a job, polls it
and downloads the result inside one call, and every failure on the way is
thrown as a transport error. `withTransportRetries` in
`src/core/run-context.ts` then repeats the whole call, which submits and pays
for a new job: up to four jobs for one attempt. Speech and image generation
have the same shape wherever a result is fetched in a second request.

What I expect: after the provider has accepted a request, polling and
downloading are retried against that same job or link, inside the gateway,
with backoff. If the result still cannot be fetched, throw a `ProviderError`
of kind `timeout`. Only a failure of the submission itself may be a transport
error.

Add unit tests under `test/unit/` that drive the gateway with a stand-in for
the network and show that one failed poll and one failed download lead to
exactly one submission. If the gateway cannot be given a stand-in today,
change its constructor so that it can; do not reach the real network.

## 2. ffmpeg and ffprobe need a time limit (`SPEC.md`, section 8)

`src/core/media.ts` waits for a child process for ever. Kill a process that
runs longer than `LIMITS.toolTimeoutSec` and throw an ordinary `Error` that
names the tool and the limit, so the run stops as a crash and can be resumed.
Add a unit test with a process that never exits and a short limit.

## 3. A message that says something that did not happen

`src/stages/speech.ts`: when the pronunciation judge answers `yes` on the last
allowed attempt, the gate's details say that the one new take this check may
ask for "was already made". None was. Say what happened.

## 4. The command line

`src/cli.ts` needs `--fresh`, and has to refuse it together with `--resume`
(exit 2). Check that the failure message still prints a resume command that
now does something.

## Leave alone

- The heteronym list in `src/core/text.ts` and how years are turned into words.
  Both wait for the first live run.
- The model slugs, voices and prices in `src/config/` and in the gateway. They
  are placeholders until there is an API key.

## When you are done

Update `agent-notes/PROGRESS.md` and `agent-notes/DECISIONS.md`. For the
resume and the fresh run, write down in one or two sentences how the mechanism
works, so that the next reader does not have to rediscover it from the code.

## Where things stand

Written by the runner from `npm run verify`. This is session 5 of at most 12.

18 of 21 acceptance criteria are met.

Criteria not met yet:

- AC-19 resume after failure: AC-19 resume after a failed gate gives the failed stage new attempts and keeps the stages before it: AssertionError: Failed: No usable dialogue clip after 3 attempts: heygen/heygen-avatar-6-turbo failed (rejected).
- AC-20 fresh: AC-20 fresh run pays for every call again, and is what the next identical run replays: AssertionError: expected 14 to be 28 // Object.is equality
- AC-21 judge without verdict: AC-21 lip judge without a verdict asks again about the same clip when the call fails: AssertionError: expected [ 'heygen/avatar-iv', …(1) ] to deeply equal [ 'heygen/avatar-iv' ]
