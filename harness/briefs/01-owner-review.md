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
