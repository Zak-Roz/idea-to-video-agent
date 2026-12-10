# Design conversation

**Design conversation (condensed, not a verbatim export).** The full transcripts of the 20 agent sessions are in `harness-log/sessions/`. The conversation in which the harness was designed ran over three days in Claude Code; this is a summary of its turns, in order.

| # | What I asked | What came out of it |
|---|--------------|---------------------|
| 1 | Research the task and the vacancy; what is actually being graded? | The harness, not the amount of code. Questions sent to Holywater: is the line given or written, must it be on camera, which language |
| 2 | Write the spec and turn every requirement into a test | `SPEC.md`, contract types, fake providers, 18 acceptance criteria written before any implementation |
| 3 | Design and build the harness | Contract locked by a git tag; a runner that judges only by `npm run verify`; sandboxed sessions; a reviewer from another vendor |
| 4 | Lock the contract and start the agent | 0 to 18 criteria in one session of 17 minutes |
| 5 | Why is Claude listed as a contributor, and under the wrong e-mail? | History rewritten; no co-author lines since |
| 6 | Read all of the agent's code | `--resume` did nothing after a failure; a failed run could not be repeated; a judge failure cost a new clip. Contract v3 |
| 7 | Here is the API key | One live call of every kind: three requests refused, three limits no real output could meet. Contract v4 |
| 8 | (agent stalled at 21 of 22) | The agent reported that a test of mine contradicted the spec. Contract v5 |
| 9 | Run the paid evaluation | Six ideas out of six, 0.51 USD and 4.5 minutes per video |
| 10 | A man speaks in a woman's voice; the start is silent; can we add music? | Voices in pairs by kind (v6). Four ways to fill the silence built by hand and listened to |
| 11 | Try the long clip; try a crowded place | Compared on a rainy alley and a noisy cafe |
| 12 | Take the loop | Scene sound in the pipeline, as decoration that can never fail a run (v7) |
| 13 | Open the PR; remove local paths, also from history | Logs redacted, branch history rewritten (v9, v10) |

What I decided myself at each step: which findings became criteria, which limits to change after measuring, which sound variant to keep after listening, and when to publish.
