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

# Owner's brief: the voice has to suit the character (2026-12-10)

A person watched the first live results. They are good, and in one of them a
man speaks in a woman's voice: his first two takes were rejected by the
truncation gate, and the third attempt took "the other voice", which was the
only other voice there was. `SPEC.md` is v0.6; search for "(v0.6)". The
contract types changed, so the gate starts red at typecheck, and AC-23 is new.

What changed in the contract:

- `ModelConfig.voices` is two voices of each kind, `female` and `male`.
- The script output has `character.voiceKind` in place of `character.voice`.
  The script model is told nothing about voice names; it says which kind of
  voice the character needs.
- `Script.character` in `script.json` has both: `voiceKind` as the model gave
  it, and `voice`, the first voice of that kind.

What is yours:

1. The script prompt: ask for the kind of voice that suits the character as
   described. No voice names in it.
2. The speech stage: within a set, two attempts in the first voice of the kind
   and one in the second; never the other kind.
3. `src/config/models.ts`: female `sarah`, `jessica`; male `george`, `brian`.
4. Preflight checks all four voices against the speech model's catalog entry.
   Update the unit test for the unknown voice accordingly.

Leave alone: everything about sound other than the voice. Whether the final
file gets music under it is being decided separately.

When you are done, update `agent-notes/PROGRESS.md` and
`agent-notes/DECISIONS.md` as usual.

## Where things stand

Written by the runner from `npm run verify`. This is session 14 of at most 12.

2 of 23 acceptance criteria are met.

Broken checks, which come before any criterion:

- typecheck:
```
src/config/models.ts(11,3): error TS2739: Type 'string[]' is missing the following properties from type 'Readonly<Record<"female" | "male", readonly [string, string]>>': female, male
src/config/models.ts(25,27): error TS2339: Property 'join' does not exist on type 'Readonly<Record<"female" | "male", readonly [string, string]>>'.
src/providers/openrouter/gateway.ts(743,27): error TS2488: Type 'Readonly<Record<"female" | "male", readonly [string, string]>>' must have a '[Symbol.iterator]()' method that returns an iterator.
src/stages/script.ts(69,50): error TS2339: Property 'voice' does not exist on type '{ description: string; voiceKind: "female" | "male"; }'.
src/stages/script.ts(69,76): error TS2339: Property 'voice' does not exist on type '{ description: string; voiceKind: "female" | "male"; }'.
src/stages/script.ts(72,5): error TS2741: Property 'voiceKind' is missing in type '{ description: string; voice: any; }' but required in type '{ description: string; voiceKind: "female" | "male"; voice: string; }'.
src/stages/script.ts(74,40): error TS2339: Property 'voice' does not exist on type '{ description: string; voiceKind: "female" | "male"; }'.
src/stages/script.ts(125,50): error TS2740: Type 'Readonly<Record<"female" | "male", readonly [string, string]>>' is missing the following properties from type 'readonly string[]': length, concat, join, slice, and 26 more.
src/stages/script.ts(190,53): error TS2740: Type 'Readonly<Record<"female" | "male", readonly [string, string]>>
```

Criteria not met yet:

- AC-01 line extraction: AC-01 line extraction a rejected idea ends the run with exit 2 before any model is called: TypeError: models.voices.join is not a function
- AC-02 quoted line: AC-02 a quoted line reaches the speech model unchanged the speech model receives the exact bytes of the quoted span: TypeError: voices.join is not a function
- AC-03 generated line: AC-03 a generated line is taken from the script model and spoken as written: TypeError: voices.join is not a function
- AC-05 verbatim gate: AC-05 verbatim gate passes on the first take when both recognizers hear the line: TypeError: voices.join is not a function
- AC-06 truncation: AC-06 truncation gate accepts a complete take with next to no silence after its last word: TypeError: voices.join is not a function
- AC-07 duration: AC-07 duration planning stretches the establishing shot so that a very short line still gives 8 seconds: TypeError: voices.join is not a function
- AC-08 shot clips: AC-08 dialogue clip retries on the primary model after a refused request: TypeError: voices.join is not a function
- AC-09 assembly: voices.join is not a function
- AC-11 resume: AC-11 resume continues a crashed run without paying again for finished stages: Error: expected [Function] to throw error including 'simulated crash' but got 'voices.join is not a function'
- AC-12 cache: AC-12 artifact cache serves a second identical run from the cache, and pays for a different one: TypeError: voices.join is not a function
- AC-13 budget: AC-13 cost cap stops before the first call that would take the spend over the cap: TypeError: voices.join is not a function
- AC-14 reporting: voices.join is not a function
- AC-15 preflight: AC-15 preflight exits 2 when ffmpeg is missing: TypeError: models.voices.join is not a function
- AC-16 typecheck, lint and architecture rules: see the typecheck, lint and architecture steps
- AC-17 pronunciation: AC-17 pronunciation check passes a take the judge has no complaint about: TypeError: voices.join is not a function
- AC-18 keyframes: AC-18 keyframe gate accepts two good keyframes and shows each of them to a judge of another model: TypeError: voices.join is not a function
- AC-19 resume after failure: AC-19 resume after a failed gate gives the failed stage new attempts and keeps the stages before it: TypeError: voices.join is not a function
- AC-20 fresh: AC-20 fresh run pays for every call again, and is what the next identical run replays: TypeError: voices.join is not a function
- AC-21 judge without verdict: AC-21 lip judge without a verdict asks again about the same clip when the call fails: TypeError: voices.join is not a function
- AC-22 provider requests: AC-22 the talking model's request carries the keyframe and the accepted take as a link to the same bytes: TypeError: voices.join is not a function
- AC-23 voice: AC-23 the voice suits the character gives a woman the first female voice and a man the first male voice: TypeError: voices.join is not a function
