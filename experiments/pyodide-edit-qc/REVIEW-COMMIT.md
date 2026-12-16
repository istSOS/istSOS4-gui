# Step 5A — Review & Commit preparation and Excel export

This document describes Step 5A. Step 5B now enables versioned persistence; see
[PERSISTENCE.md](PERSISTENCE.md) for the current sender and safety contract.
No Undo/Redo or detailed audit-history feature is implemented. The final step reviews the existing local primary draft;
steps 1–4, references, selection and scientific algorithms remain intact.

## Effective provenance

`provenance.py` keeps the complete compact operation registry separate from final
messages. Each associated target has three uint8 masks: persisted components that
changed, components returned to their original state, and components replaced by
an assignment. Components are result, data pair, each configured automatic check,
human pair and quality representation/presence. No before/after observations are
stored in this registry. Target/previous-link arrays remain uint32/int32.

Correction and QC publication pass their prepared overlays to `stage_operation`.
Only actual persisted-token/pair differences acquire an association. Pending/stale
metadata alone does not create a message. In particular, QC targets and context
rows do not receive provenance merely because checks ran. Changed check slots are
retained per observation; default effective QC messages list only relevant checks
(e.g. `QC Range`, `QC Missing`, `QC Z-score`). Complete parameters remain in the
registry. Custom operator messages are preserved verbatim after validation.

Final composition walks the observation's component chain backward. Returning a
component to its original state closes its earlier chain. Quality assignments and
numerical replacement operations supersede the components they replace; successive
affine/drift corrections retain their causal sequence. Operations relevant to any
remaining component appear once in chronological order, separated by `; `.

Thus interpolate → restore → fully restore QC → accept yields `Human accepted`.
If numerical restoration leaves check invalidation or another quality change,
the operation responsible for that remaining component is retained. Acceptance
followed by rejection does not retain a superseded acceptance. A final state equal
to the original produces no persistence record. Numeric results compare by their
stored float8 value. Other fields retain exact JSON comparison and
number/string/null/absent distinctions.

Operation message editing changes only that registry message and projection
revision, not values, flags, pending QC or scientific outcomes. Effective groups
are rebuilt. Individual 120-byte printable-ASCII policy, configurable 512-byte
combined default, advisory 256 bytes and the verified backend's stricter 255-byte
storage limit all remain explicit. Nothing is truncated. Invalid legacy messages
and oversized combinations are displayed and block message readiness.

## Python-owned projection and bounded review

`commit_plan.py` builds a revision-checked plan in 1,000-primary-row steps. Counts,
component categories, exact unique upload count, duplicate/type checks, effective
messages and group membership remain in Python. Group members are compact uint32
indices; a boolean upload mask supplies exactly the modified export membership.
There are no full primary/reference arrays in React. Group, operation and
observation detail pages are limited to 200 rows (UI pages use 25).

The plan covers the primary editing extent only, independently of selection,
table filters, chart zoom and private historical rows. Reference observations are
never included. Modification categories can overlap and are not summed for upload
count. Group totals equal upload count. Duplicate exact IDs fail structural
readiness and cannot produce bulk bodies; grouping keeps only one representative
per ID. Conflicting duplicate source rows must be resolved/reloaded before future
persistence. Unchanged counts describe unchanged loaded rows in such invalid input.
Unknown/absent quality becoming a known encoding can affect multiple component
counters as well as the representation counter.

Readiness separately reports valid messages, unresolved automatic QC, identifier
compatibility/uniqueness, group consistency and structural projection validity.
Step 5B enables Commit after readiness and explicit confirmation. Preparation/cancellation,
message editing and export do not mark any observation as uploaded. Reset clears
all draft operations and invalidates plans; after persistence it restores the latest
confirmed baseline. Close releases the workspace.

## Verified BulkObservations contract

Rechecked readonly istSOS4 checkout `afab7569820e5948a453c80704e4b0d0e1cc224b`:

- `api/app/v1/endpoints/update/bulk_observation.py:53` — component allowlist.
- `:84–157` — `PATCH /v1.1/BulkObservations`, shared `commit-message` header,
  one server Commit and transaction per request; mismatched Datastream/observation
  identity rolls back the request. Versioned unchanged rows can fail a request.
- `:160–231` — body parser: list of exact `Datastream`, `components`, `dataArray`
  sets; Datastream/observation IDs must be JSON integers, unique across all sets.
- `:234–271` — result coercion and quality JSON conversion.
- `api/app/v1/endpoints/update/functions.py:50–76` — `set_commit` role/header
  contract; QC-service identities reject a caller-supplied message.
- `api/app/models/commit.py:47` — `String(255)` storage limit.

Prepared request example (documentation only):

```http
PATCH /v1.1/BulkObservations
Content-Type: application/json
commit-message: QC Range; Human accepted

[{"Datastream":{"@iot.id":142},"components":["@iot.id","resultQuality"],"dataArray":[[9007199254740993,63]]}]
```

`workspace.bulk_page(group, offset=0, limit=1000)` returns a raw exact JSON body,
shared headers and nextOffset; it never sends anything. Within one message group,
rows are partitioned into sets by changed field names. Only `result` and/or
`resultQuality` are emitted; no time, review pseudo-field, local operation ID or
server commit_id is invented. Python emits exact JSON identifiers and round-trip-safe
JSON numbers for numeric results. Integer validation respects SQL bigint
range; string fixture IDs remain exportable but cannot be bulk-persisted.

Each unique modified ID belongs to one group and one future bounded request,
giving one final version per observation rather than versions per local operation.
Do not send a `persistence_record` object directly. Future Step 5B must recheck
baseline conflicts, deployed route availability, editing authorization, pending QC
and database coercion. Exact local Decimal literals remain in the working draft
and workbook even when the wire value uses the shorter binary64 spelling.

## Workbook format and importer compatibility

The exporter reuses the installed SheetJS `xlsx` library, served to the existing
classic Pyodide Worker by the fixed `/api/qc/local/xlsx-library` asset handler.
Standalone tracing includes the existing library file; no dependency is added.
Python generates all final rows and messages in bounded 1,000-source-row pages,
including empty pages for sparse modified exports, allowing progress/cancellation
without scanning an entire sparse year in a single call.

Modes: **modified observations** uses exactly the upload mask; **complete dataset**
includes all primary rows with final draft values, never reference rows. The
primary sheet follows the original `observationExport.ts` format:

1. `time` — ISO text, original timestamp semantics/precision and explicit ±hhmm.
2. `result` — numerical text to avoid Excel's 15-significant-digit loss; empty for
   null/absent results, original configured numeric missing sentinels retained.
3. `resultQuality` — numeric cells for safe two-bit integer masks; other raw
   JSON/quality values retained as text where needed.
4. `commitMessage` — final effective per-observation message (empty if unchanged).
5. `observationId` — exact JSON identifier token as text, preserving number/string
   type and integers above 2^53.
6. `resultJSON`, 7. `resultQualityJSON` — exact JSON tokens, distinguishing JSON
   strings/numbers/null and absence (empty token), preserving structured values.

Extra columns follow the import-compatible first three columns, as the original
export's commitMessage already does. Formula-like strings remain text cells.
Datastream sheet sanitizing/31-character limits and station/last-observation file
naming follow the original convention. The file date rounds upward to a whole
second so fractional observations are not later than the filename date.

`Commit summary` contains source/Datastream identity, extent, loaded/exported/upload
counts, pending/invalid counts and message-group totals. `Exact data notes`
documents the lossless columns and import limits. Export never clears drafts.

**Verified legacy importer limitations:**
`utils/jobs/xlsx2istsos/observations.py:43–88` requires first columns exactly
`time,result,resultQuality`; `:94–128` reads **every** worksheet and resolves names
to Datastreams. Therefore the metadata-rich workbook must have its primary sheet
extracted to an otherwise identical station-named workbook before that importer
is used. This is stated in the GUI and workbook. The importer also rejects empty
results, duplicate times, temporal intervals, and irregular sampling when a
samplingFrequency is configured. It ignores observation IDs and per-observation
commit messages, and can change structured quality types; it is not a replacement
for Step 5B's versioned PATCH workflow. No importer/server code was changed and
no direct whole-workbook round-trip compatibility is falsely claimed. Exact JSON
columns retain all such states for inspection/future lossless tooling.

## Memory and cancellation limits

The authoritative dataset/selection/provenance and plan remain in Python. Only
bounded export rows enter JavaScript, directly into SheetJS worksheet cells;
there is no complete intermediate row list or React dataset. SheetJS still
requires the complete worksheet representation plus ZIP/output buffers in Worker
memory. A year of 525,600 rows fits Excel's 1,048,576-row sheet limit, but browser
memory can constrain annual exports, especially with long strings and low-memory
devices. The annual projection is functionally tested; a full annual browser XLSX
package was not rerun. Cells exceeding Excel's 32,767-character limit fail clearly
instead of truncating. Invalid timestamps fail export explicitly.

Extraction, summary pages and pre/post-packaging checkpoints are cancellable.
Synchronous SheetJS ZIP generation/library loading cannot be interrupted mid-call;
cancellation is honored at the next checkpoint and suppresses download. No main
UI thread compression occurs. Temporary workbook references are dropped on
success/failure/cancellation, bytes transfer to the UI, and download URLs are
revoked. The scientific workspace survives export errors/cancellation.

## Verification

Focused regression coverage includes no-op QC/pending-only changes, only-two-row
QC changes, individual changed check slots, sequential/overwritten/restored
corrections, human review, dependency invalidation, combined limits/message edits,
unique group membership/counters, duplicate/unsupported IDs, exact bounded bulk
JSON, sparse/complete/modified export pages and real SheetJS XLSX round trips.
A single annual-size fixture verifies 525,600 primary rows, one final acceptance
group and bounded final request generation. It scales production workspace arrays
with a lazy exact-row fixture; it does not retrieve real annual observations.

`test_verified_contract.py` runs with readonly mounts of the inspected backend
files and executes only AST-extracted pure parsers. It verifies generated bulk
bodies and the primary-sheet column layout against actual server/importer code,
including the metadata-sheet limitation. No API/database machinery is imported.
UI/Worker regressions verify disabled persistence, bounded group inspection,
operation editing, library packaging, real XLSX cells, and cancellation without
releasing the primary workspace. No benchmark campaign or server write was run.
