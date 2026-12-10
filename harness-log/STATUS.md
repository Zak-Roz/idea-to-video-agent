# Status

Written by the runner from the output of `npm run verify`. Do not edit.

**21 of 22 acceptance criteria met.**

| Step | Result |
|------|--------|
| contract | ok |
| typecheck | ok |
| lint | ok |
| architecture | ok |
| fakes | ok |
| unit | ok |
| acceptance | FAIL |

| Criterion | Result | First failure |
|-----------|--------|---------------|
| AC-01 line extraction | pass |  |
| AC-02 quoted line | pass |  |
| AC-03 generated line | pass |  |
| AC-04 normalizer | pass |  |
| AC-05 verbatim gate | pass |  |
| AC-06 truncation | FAIL | AC-06 truncation gate accepts a complete take with next to no silence after its last word: AssertionError: Failed: No take passed after 3 attempts: the take is cut off: it ends loud instead of dying away. |
| AC-07 duration | pass |  |
| AC-08 shot clips | pass |  |
| AC-09 assembly | pass |  |
| AC-10 final qc | pass |  |
| AC-11 resume | pass |  |
| AC-12 cache | pass |  |
| AC-13 budget | pass |  |
| AC-14 reporting | pass |  |
| AC-15 preflight | pass |  |
| AC-16 typecheck, lint and architecture rules | pass |  |
| AC-17 pronunciation | pass |  |
| AC-18 keyframes | pass |  |
| AC-19 resume after failure | pass |  |
| AC-20 fresh | pass |  |
| AC-21 judge without verdict | pass |  |
| AC-22 provider requests | pass |  |
