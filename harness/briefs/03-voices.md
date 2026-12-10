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
