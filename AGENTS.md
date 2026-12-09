# AGENTS.md

One command turns a short idea into a vertical video in which a character says
one line on camera, word for word. `SPEC.md` is the contract. This file is the
map and the rules for any agent working here.

## Commands

| Command | What it does |
|---------|--------------|
| `npm run verify` | The gate: contract lock, typecheck, lint, architecture rules, fakes, unit tests, acceptance criteria. Exit 0 only when all pass |
| `npx vitest run test/acceptance/<file>` | One criterion while iterating |
| `npm run format` | Apply formatting and safe lint fixes |
| `npm run generate -- "<idea>"` | The product. Needs `OPENROUTER_API_KEY`; never run it in an agent session |

## Layout

| Path | Owner | Notes |
|------|-------|-------|
| `SPEC.md`, `AGENTS.md`, `src/contracts/` | locked | What to build, and the types, schemas and limits to build it against |
| `test/acceptance/`, `test/fakes/`, `test/support/` | locked | The acceptance criteria as tests, and the fake providers they run on |
| `harness/`, `.github/`, `tsconfig.json`, `biome.json`, `vitest.config.ts` | locked | The gate and the runner |
| `harness-log/` | runner | Session log, status and transcripts. Never written by an agent |
| `src/` (except `src/contracts/`) | you | The implementation |
| `test/unit/` | you | Your own tests. They run as part of the gate |
| `agent-notes/` | you | `PROGRESS.md`, `DECISIONS.md`, `CONTRACT-ISSUES.md` |

Expected shape of `src/`: `index.ts` (exports listed in `src/contracts/api.ts`),
`cli.ts`, `graph/` (LangGraph wiring), `stages/` (one plain function per stage),
`providers/openrouter/` (the real gateway), `config/` (model slugs), and
whatever shared modules you need.

## Rules

1. **Locked files stay as they are.** The file tools refuse to edit them, the
   sandbox makes them read-only, and the runner discards any session after which
   they differ from the contract tag. If a test or the spec looks wrong,
   write what and why in `agent-notes/CONTRACT-ISSUES.md` and move on to other
   work. A person decides.
2. **Make the tests pass by implementing the behaviour.** Code that recognises
   the fakes, test model names or test inputs is a defect, and a reviewer looks
   for exactly that.
3. **No suppressions.** No `@ts-ignore`, `@ts-expect-error`, `biome-ignore`.
   Fix the cause.
4. **Architecture** (checked by the gate): only `src/graph/` imports
   `@langchain/*`; only `src/providers/openrouter/` imports `@openrouter/sdk`;
   nothing under `src/` imports from outside `src/`; only `src/cli.ts` reads
   `process.env`; programs are started with `spawn` or `execFile` and an
   argument array, never a shell string.
5. **Sandbox.** Run TypeScript with `node --import tsx file.ts`; `npx tsx`
   needs a socket the sandbox does not allow. Temporary files go under
   `os.tmpdir()`, never a literal `/tmp`.
6. **Offline.** There is no API key in a session and the network is closed
   except for the package registry and documentation. Everything is built and
   tested against the fake providers. Do not try to reach a paid API.
7. **Look it up.** For OpenRouter request and response shapes read
   `https://openrouter.ai/docs/llms.txt` and the pages it links; for LangGraph
   and Zod read the installed packages under `node_modules/` or their docs. Do
   not rely on remembered API shapes.
8. **The line is never rewritten.** No code path may pass the line through a
   model, a normalizer or a formatter on its way to the speech model
   (`SPEC.md`, section 6).
9. **Git.** Commit often, with messages starting `agent: `. Use only
   `status`, `diff`, `log`, `show`, `add`, `commit`, `mv`, `rm`, `restore`.
   No pushing, tagging, amending, branch or history changes. A commit message
   is a subject and, if needed, a body: no `Co-Authored-By` trailer and no
   "Generated with" line.
10. **Decide and record.** When the spec leaves a choice open, choose the
   simpler option and add a line to `agent-notes/DECISIONS.md`.

## Done

`npm run verify` exits 0, the work is committed, and `agent-notes/PROGRESS.md`
says what was done, what is left and what the next session should know.
