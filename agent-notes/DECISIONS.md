# Decisions

Choices the implementing agent made where the spec left one open. One entry
each: the choice, the reason, the section of `SPEC.md` it concerns.

- **Retries live inside each stage function; the graph has one node per stage.**
  Conditional edges route a handled failure to `report` and a failed final
  check back to `assemble` (with `assembleAttempt` in the state). Simpler than
  one node per attempt, and stages stay plain functions testable without the
  graph. (12, 8)
- **The manifest is folded from `events.jsonl`.** Gates, attempts, costs and
  stage durations are events first; `report` builds the manifest from them. A
  crashed run's paid calls therefore stay in its cost total after `--resume`,
  and the cost cap on resume starts from the spend already logged. If a node
  crashes halfway, gates it recorded before the crash appear again when it
  reruns on resume. (5, 9, 10)
- **Media file list lives in the graph state** (`artifacts`, appended per node,
  last entry per path wins), so a rebuilt `final.mp4` is listed once with its
  final hash. Lip-judge contact sheets and the extracted final sound track are
  included: they are media files of the run. (5)
- **Preflight runs inside the intake node**, before the input rules, and is
  recorded as gate `preflight.environment` under stage `intake` (there is no
  preflight stage name). It is not repeated on `--resume`. (3, 11)
- **`--resume` of an unknown run id** returns exit 2 with an in-memory manifest
  and writes nothing: creating a directory for a run that never existed would
  leave a fake run behind. The id must match the run-id format before it is
  used in a path. (3)
- **A request with neither idea nor resume id** is a new run with an empty idea;
  intake rejects it as `empty`, so it gets a manifest like any invalid input. (3)
- **Shot ids are `establishing` and `dialogue`.** Line id is
  `line-<first 12 hex of sha256>`. (5)
- **The quoted-mode script model sees the line text** (models may read it), with
  an instruction not to quote it; its schema still has no field for it. A model
  answer with an extra field (such as `line`) fails `script.schema` and is
  retried with the issue fed back. (6)
- **A generated line outside 6 to 20 words fails `script.schema`**, not
  `script.lint`: it is a shape rule, and the lint is about pronunciation. (6)
- **An unknown `character.voice` from the script model** is replaced by the first
  configured voice instead of failing the script. The alternate voice for the
  third take is the first configured voice that differs. (8)
- **Speech gate order per take:** text identity, length (before any recognizer
  is paid for), verbatim, truncation; the pronunciation judge only hears takes
  that passed every hard gate. Truncation uses the latest word end over all
  transcripts of the take. (7.1)
- **Pronunciation `yes`** records `fail` (soft) and makes one new take. A second
  `yes` records `warn` and keeps the take. If the new take then fails a hard
  gate on every remaining attempt, the earlier take is kept, so the soft check
  can never fail the run. (7.2)
- **The dialogue clip is made before the establishing clip**: it is the one more
  likely to fail, so the run stops before paying for the other. (4, 8)
- **Establishing duration is whole seconds**: `ceil(9 - paddedSec)`, clamped to
  3..8 and to what keeps the total under 30 s. Aiming at 9 s leaves margin over
  the 8 s minimum after frame rounding; many video models take integer seconds.
  (4, 7.4)
- **Fallback clip attempts are numbered on from the primary's** (1, 2, then 3),
  so `clips/<shotId>-<n>.mp4` never collides. (8)
- **Clip checks**: all deterministic checks run on every clip (format, motion,
  duration) so each failing one is reported; the lip judge runs only when they
  all pass. Lip frames are sampled at 8 fps over `[leadIn, leadIn + raw take]`
  as 4x3 contact sheets; the denser re-check uses 16 fps. One
  `clip.lip_activity` gate per clip, after any re-check. (7.4)
- **A clip refused on every attempt** fails with gate `null` (no gate was
  evaluated); the message names the last model and error kind. (8)
- **Assembly** scales and crops each clip to 720 x 1280 at 30 fps, places the
  padded take at the dialogue start, applies a gain computed from the padded
  take's measured loudness, and adds a limiter only when the predicted true peak
  would pass -1.5 dBTP. The dialogue shot is cut to the padded take's length
  (rounded up to a frame). (6, 7.5)
- **Cache keys** hash content, never paths or run ids: stage, a stage version,
  capability, model, request parameters, attempt and the SHA-256 of every input
  file. Derived media is written with ffmpeg's bit-exact flags so it hashes the
  same on every run. (9)
- **Cost cap check** is `spent + estimate > cap` before every try of a paid call,
  including transport retries; a cache hit costs nothing and is not checked. (10)
- **OpenRouter gateway estimates** are fixed, deliberately high per-call prices
  (`ESTIMATED_USD`) until the live spike gives catalog prices (V6). (10, 11)
- **Default voices** are placeholders (`Rachel`, `Adam`) until V3 says how the
  speech model names voices. (11)
- **SDK client errors** (review, session 4): only `ConnectionError` and
  `RequestTimeoutError` are `transport`; every other `HTTPClientError`
  (invalid request, aborted, unexpected) is `rejected`, because sending it again
  would fail the same way. A network failure while reading a result body or
  downloading a remote file is `transport`. (8; `ProviderErrorKind`)
- **Media ledger** (review, session 4): `RunContext.media()` appends every file
  it describes to `runs/<runId>/artifacts.jsonl` the moment it is written. The
  report merges graph-state artifacts with this ledger and re-hashes each file
  that still exists, so media from a stage that failed after writing is listed
  and every entry matches the bytes on disk. The extra file is not in the
  section 9 layout; it is bookkeeping like `events.jsonl`. (5, 9)
