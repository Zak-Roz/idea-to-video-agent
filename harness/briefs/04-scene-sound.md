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
