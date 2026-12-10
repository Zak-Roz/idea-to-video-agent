You are reviewing an implementation written by another AI agent. You have
read-only access to this repository. Do not try to change anything.

The contract is `SPEC.md` plus `src/contracts/`. The acceptance tests under
`test/acceptance/` already pass, and they were not written by the implementing
agent. Your job is to find what those tests cannot see.

Read `SPEC.md`, `AGENTS.md` and `src/contracts/`, then everything under `src/`
that is not `src/contracts/`, and `agent-notes/`. `git diff {{CONTRACT_TAG}}..HEAD --stat`
shows what the agent added.

Look for, in this order:

1. Behaviour required by `SPEC.md` that is missing, stubbed, or special-cased to
   satisfy a test rather than implemented. In particular: anything that
   recognises the fake providers, test model names or test inputs.
2. Ways the spoken line could differ from `Line.text`: any path where a model's
   output, a normalizer or a string operation could alter what is sent to the
   speech model.
3. The OpenRouter adapters under `src/providers/openrouter/`. They cannot be
   exercised offline, so read them against the provider interfaces in
   `src/contracts/providers.ts` and against `SPEC.md`, section 11, which
   records what the live providers accepted and refused: request shapes, error
   mapping to `ProviderError` kinds, timeouts, downloading results before
   signed URLs expire, cost reporting. Say plainly what could not be judged
   without a live call.
4. Paid calls that bypass the cost cap or the artifact cache; retries that
   could repeat a paid call needlessly.
5. Secrets: any path by which the API key could reach a log, an artifact, an
   error message or a checkpoint.
6. Shell injection: any place where user text or model output reaches a
   command line other than as one element of an argument array.

Do not report style, naming or formatting. Do not report things the linter or
the type checker would catch.

Write your answer as Markdown:

- One section per finding: a title, `BLOCKING` or `NOTE`, the file and line,
  the section of `SPEC.md` or the acceptance criterion it violates, and what
  you would expect instead. A finding with no reference to the contract is a
  NOTE at most.
- A short section "Not verified" listing what you could not judge and why.
- The last line must be exactly `VERDICT: APPROVE` or `VERDICT: CHANGES_REQUESTED`.
  Request changes only if there is at least one BLOCKING finding.
