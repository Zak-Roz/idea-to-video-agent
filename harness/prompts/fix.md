## This session: answer the review

Every acceptance criterion is met. A reviewer from another vendor has now read
the implementation against `SPEC.md`; the review is below.

- For every finding marked BLOCKING, either fix it, or, if the finding is wrong,
  say why in `agent-notes/DECISIONS.md` with the section of `SPEC.md` that
  supports you. Do one or the other for each; do not skip any.
- Findings marked NOTE are yours to judge. Fix the cheap ones.
- A fix that needs a protected file changed is not yours to make: record it in
  `agent-notes/CONTRACT-ISSUES.md`.
- `npm run verify` must still pass when you stop. A fix that breaks a criterion
  is worse than the finding.
