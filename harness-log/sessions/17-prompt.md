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

# Owner's brief: the scene's own sound under the film (2026-12-10)

A person listened to the results and found the silent first shot wrong: a film
that opens in silence feels unfinished. Four ways to fill it were made by hand
from live output and listened to. The one chosen is in `SPEC.md` v0.7, section
4, "Scene sound"; search for "(v0.7)" for everything else. The contract types
changed, so the gate starts red at typecheck; AC-24 is new, and AC-04, AC-09,
AC-10, AC-14 and AC-18 have new cases.

What is yours:

1. The establishing clip is asked for with `sound: true`, unless the run says
   `--no-sound` (`RunRequest.sceneSound`, `--no-sound` on the command line).
2. The bed: SPEC section 4 says exactly what it is made of, how loud, and how
   it fades. The level is taken from the steadiest stretch, not from the whole
   clip: one loud event must not make the rest inaudible. Find the steadiest
   stretch by measuring, with ffmpeg; the fakes put an event in the sound so
   that a wrong choice shows. Write it to `sound/bed.wav` and list it with the
   run's media.
3. The check before the bed is used, and the soft gate `sound.no_speech`. It
   reuses the two-of-three rule you already have, with nothing as the line.
4. Sound notes: SPEC section 7.1. They come off a recognizer's transcript and
   off its word timings, and never off the line. This matters with no bed too:
   a recognizer can write `[music]` for any film.
5. The second assembly attempt is now a film without the bed. Until now the
   second attempt rebuilt the same file, which could not change anything.
6. The loudness of the final file is set after the bed is mixed in.
7. The gateway: `generate_audio` follows `sound` for the establishing models.
   Add it to the unit tests of the request bodies.
8. The keyframe gate: the mouth question only warns (SPEC section 7.3).

Leave alone: music. It was tried and not chosen.

When you are done, update `agent-notes/PROGRESS.md` and
`agent-notes/DECISIONS.md` as usual, and say in `DECISIONS.md` how the
steadiest stretch is found.

## Where things stand

Written by the runner from `npm run verify`. This is session 17 of at most 12.

17 of 24 acceptance criteria are met.

Broken checks, which come before any criterion:

- typecheck:
```
src/stages/shots.ts(287,7): error TS2322: Type '{ model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft" | "final"; attempt: number; kind: "image_to_video"; prompt: string; durationSec: number; }' is not assignable to type 'VideoRequest'.
  Property 'sound' is missing in type '{ model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft" | "final"; attempt: number; kind: "image_to_video"; prompt: string; durationSec: number; }' but required in type 'ImageToVideoRequest'.
test/unit/gateway-fetch.test.ts(28,3): error TS2322: Type '{ kind: "image_to_video"; model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft"; prompt: string; durationSec: number; attempt: number; }' is not assignable to type 'VideoRequest'.
  Property 'sound' is missing in type '{ kind: "image_to_video"; model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft"; prompt: string; durationSec: number; attempt: number; }' but required in type 'ImageToVideoRequest'.
test/unit/gateway-requests.test.ts(247,3): error TS2322: Type '{ kind: "image_to_video"; model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft" | "final"; attempt: number; prompt: string; durationSec: number; }' is not assignable to type 'VideoRequest'.
  Property 'sound' is missing in type '{ kind: "image_to_video"; model: string; imagePath: string; aspectRatio: "9:16"; quality: "draft" | "final"; attempt: number; prompt: string; durationSec: number; }' but required in type 'I
```

Criteria not met yet:

- AC-04 normalizer: AC-04 normalizer does not count a tag in square brackets as words: AssertionError: expected false to be true // Object.is equality
- AC-09 assembly: AC-09 the assembled file follows a timeline of the establishing shot and then the dialogue shot: AssertionError: expected [ { …(2) } ] to have a length of 2 but got 1
- AC-10 final qc: AC-10 final-file gate passes a film with scene sound under it: what a recognizer notes about sound is not a word: AssertionError: expected [ …(2) ] to deeply equal []
- AC-14 reporting: AC-14 manifest lists every gate that was checked, including the ones that failed first: AssertionError: gate sound.no_speech is missing from the manifest: expected false to be true // Object.is equality
- AC-16 typecheck, lint and architecture rules: see the typecheck, lint and architecture steps
- AC-18 keyframes: AC-18 keyframe gate only warns when the mouth is not closed: AssertionError: Failed: No usable dialogue keyframe after 3 attempts: the judge rejected the image (mouthClosed: no).
- AC-24 scene sound: AC-24 a film with scene sound asks the establishing model for sound, and uses it when no recognizer hears words in it: AssertionError: expected [ undefined ] to deeply equal [ true ]
