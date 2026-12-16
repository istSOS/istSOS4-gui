# Local observation provenance and future istSOS4 PATCH persistence

Step 5B now implements versioned BulkObservations persistence. See
[PERSISTENCE.md](PERSISTENCE.md) for the current contract, baselines and retry rules.
Step 5A adds effective provenance, message editing and bulk request preparation;
[REVIEW-COMMIT.md](REVIEW-COMMIT.md) is the current grouping/export contract.
The Local workspace always requires non-empty operation messages, independently
of whether the GUI's history/versioning display is enabled.

## Verified backend contract

Inspected the local `istSOS4` checkout at `afab756` (the inspected Python files
were clean), specifically:

- `api/app/v1/endpoints/update/observation.py`: `update_observation`,
  `parse_phenomenon_time`, `ALLOWED_KEYS`.
- `api/app/v1/endpoints/update/functions.py`: `set_commit`,
  `get_observation_datastream_type`, `update_observation_entity`.
- `api/app/models/observation.py` and the existing GUI `ui/lib/commit.ts`.

The actual route is `PATCH /v1.1/Observations(<integer observation_id>)`.
The route takes the **`commit-message` HTTP header**. It does not accept a
`commitMessage` payload property. Its allowed payload includes `result` and
`resultQuality`; data state and human validation remain pairs inside the existing
resultQuality bitmask, not new API fields. A future request could look like:

```http
PATCH /v1.1/Observations(9007199254740993)
Content-Type: application/json
commit-message: Offset b=1.25; QC selected: 1:flagRange(min=0,max=10)

{"result":6.25,"resultQuality":14}
```

This is documentation only. Do not send the internal persistence-projection
record as the PATCH body. The server calls `set_commit`, creates its own Commit
with encodingType `text/plain` and the authenticated author (or anonymous), and
adds its own `commit_id` inside the transaction. Local operation IDs are unrelated
to server Commit IDs and must never be sent as `commit_id`.

When VERSIONING **or AUTHORIZATION** is active, ordinary editing users require a
message. The update helper treats role **`qc`** specially: it rejects a supplied
commit message (`QC user cannot provide commit message`) and uses that QC user's
existing server Commit. Future interactive persistence must therefore use a
suitable editing identity; it must not blindly reuse a QC-service identity.
This differs from the create helper's sensor-role rule. A shared bulk message does
not imply a shared server Commit ID: separate PATCH requests invoke set_commit
separately. No batch/transaction reuse convention has been assumed.

The route also accepts an optional `$filter=phenomenonTime eq <datetime>`.
The parser takes the first instant of a time interval; its query helper compares
against the stored phenomenonTime lower bound. The Local record retains the raw
original phenomenonTime so a future writer can implement that contract exactly.
Do not substitute the chart's end-of-interval timestamp for that lower bound.
The inspected route types IDs as integers: fixture/string identifiers remain
exact locally but require validation against the deployed API before writing.
Never pass large IDs through JavaScript Number or silently coerce arbitrary IDs.

## Message limits and backend storage

The inspected backend has an additional **255-character storage limit**:
`api/app/models/commit.py:47` declares `Column(String(255))`,
`database/istsos_schema_versioning.sql:377` declares `message VARCHAR(255) NOT NULL`,
and `database/istsos_auth.sql:48` uses the same type. With printable ASCII, this
is also **255 bytes**. The route's Header definition has no separate max_length;
set_commit checks for a supplied message and role permissions, but does not
truncate it. No custom per-header size setting was found in the checked backend
configuration. Deployment/proxy HTTP limits must still be verified before writes.

Local policy is deliberately explicit:

- Individual operation messages: **120 bytes maximum**, printable ASCII 0x20–0x7e
  only. Empty/whitespace-only input, newlines, tabs, DEL and Unicode are rejected.
  Validation counts the complete input before normalizing outer spaces. The UI
  displays a UTF-8 byte counter and rejects invalid input without clipping it.
- Combined message: **256 bytes recommended** (advisory), **512 bytes maximum by
  default** (configurable application policy). The stricter current backend's
  255-character limit also blocks message persistence readiness. The 256-byte
  recommendation does not override that backend limit.
- Configure `NEXT_PUBLIC_LOCAL_QC_COMBINED_MESSAGE_LIMIT` for the GUI (Next public
  build-time setting). It is passed into each new workspace as
  `options.commitMessageCombinedLimit`. Python validates that it is a positive
  integer, before loading observations. Invalid settings fail closed. Hosts using
  Workspace directly may supply the same option to configure; omission means 512.

Defaults use short operation names and essential parameters: `Offset b=2.25`,
`Calibrate a=1.1, b=-0.2`, or `QC selected: 1:flagRange(min=0,max=10)`.
Numerical notation is compacted losslessly. When complete exact parameters cannot
fit, the default explicitly refers to the full parameters in the registry (for
example `Set value (exact parameters in registry)` or `QC all: checks 1,2,3,4
(stored parameters)`). This selects a shorter description; it never clips a
message, value, configuration or operation record.

Combined messages concatenate only operations effective in the final persisted
components, in chronological publication order using **`; `**, retaining repeated messages. Full combined text
is always returned, even when too long. The registry and associations are never
merged, dropped or rewritten to fit a header. Over-limit observations are flagged
for explicit resolution before future persistence; scientific corrections and
QC publication remain possible. A future persistence UI must resolve those flags
without losing the original operation registry. Step 5A provides underlying operation-message editing and rebuilds effective
groups; Step 5B supplies the bounded sequential PATCH sender.

The backend contract must be rechecked against the deployed version before writes.
Local operation IDs are not server IDs. No concurrency/ETag or bulk-write
conventions have been added; conflict detection/authentication remain future work.

## Python registry and atomic publication

`provenance.py` supplies one shared staging gate for correction, QC and future
Step 3B, reference-based correction and human-review writers. A writer must:

1. Generate a meaningful default using its operation and exact parameters.
   Omitted messages request the generated default; an explicit empty/whitespace
   message is rejected. Non-printable/non-ASCII characters and operation messages
   over 120 bytes are rejected. Operators may replace or expand the suggested text.
2. Prepare its values/flags and call `stage_operation` with all affected primary
   observation indices, direct targets, operation parameters, message and next
   workspace revision.
3. Prepare derived counters and publish the staged state, operation registry and
   association heads together. Nothing is appended directly to the live registry.

The registry stores one message and parameter object per operation. Sorted uint32
`targets` and aligned int32 `previous` operation IDs form per-observation chains,
with one int32 `operation_heads` array for the workspace. Direct correction
indices are retained separately when needed, so returned associations distinguish
value targets from dependency invalidations. No observation values or flag
snapshots are duplicated in the registry. Original fields remain in the immutable
raw arena; final values/flags remain in the working arrays/token dictionaries.

Corrections associate indirectly affected QC observations only when persisted
quality bits actually change. QC records likewise exclude changes solely to
non-persisted validity/pending markers. Revalidation is associated with those same
observations. A successful no-op QC does not add an unnecessary operation.
Operation timestamps/revisions record publication, not preview creation.

Preview, message editing, navigation and selection create no committed operation
records. Cancellation/classification failure and failed derived-state preparation
publish no operation or link. Reset is a discard action, not a future server
modification: it restores source state and clears the registry and all heads.
There is no before/after audit log, Undo/Redo or persistent recovery.

## Read-only exact persistence projection

Inside Python, `workspace.persistence_record(index)` returns a modified primary
observation or None. `workspace.persistence_page(cursor=0, limit=25,
revision=None)` provides bounded records (limit 1–200) and `nextCursor`. Subsequent
pages should pass the returned revision; any mutation requires restarting the
projection. Cursors belong to one live workspace and must be discarded on close.
Neither table filters, selection nor navigation restrict this projection. The
Worker exposes only this bounded page operation; it makes no HTTP requests.

Records contain:

- `idToken`: the exact JSON identifier token, including numeric/string type.
- `original` / `draft`: exact JSON field-token maps for the **loaded persisted
  projection**, retaining immutable IDs/time and original absent-vs-null fields.
  These are not snapshots of fields the API did not retrieve.
- `changedFields`: only changed `result` / `resultQuality` fields.
- `operations`: final effective local operation metadata in publication order,
  including direct/dependency effect and one operation message.
- `commitMessage`: a deterministic single-line join of the ordered messages with
  `; `. Repeated operation messages are retained in sequence. This is human
  text, not a new server versioning format.
- `commitMessageStatus`: exact byte count, configured combined limit, 256-byte
  recommendation, verified backend limit, over-recommendation indicator, and
  resolution issues (`combined_message_limit`, `backend_storage_limit`, or
  `invalid_operation_message` for legacy records). These checks are read-only.
- `persistenceReady`: **message-policy readiness only**. False means the message
  must be resolved before any future write. True does not bypass scientific
  validity, authentication, baseline or identifier checks.
- `qualityPending` / `staleSlots`: local scientific validity metadata, **not**
  extra PATCH fields. A future persistence UI must resolve or explicitly handle
  these markers; it must never pretend they are server fields.

The final persisted fields are compared against the original using exact Decimal
JSON numbers and type-sensitive JSON equality, preserving nested JSON, large IDs,
strings, booleans, null and absent fields. Numeric 1 and 1.0 are equivalent;
string "1" and number 1 are not. Only an actual final persisted-state difference
produces a record. Returning a value to its source does not erase relevant
operation associations or revive scientifically invalid QC flags. If its complete
persisted result/flags are restored too, it produces no future PATCH record.

A future writer should construct only the changed JSON fields from the exact
tokens, supply `commitMessage` through the existing `commit-message` header, and
recheck the baseline/auth/identifier/validity conditions before writing. It must
not JSON.parse/re-serialize numerical tokens through binary64 in JavaScript.

## Focused verification

`test_provenance.py` covers bulk and sequential operations, exact identities,
ordered messages, indirect dependencies and subsequent QC, QC-only changes,
preview/discard/stale or failed apply, failed/cancelled QC, restoration, reset,
net-unchanged states and bounded revision-checked projection. The existing
correction and scientific QC tests remain part of the regression gate. Worker
fixtures verify messages are forwarded at publication and all projections remain
read-only. No performance benchmark or server write is part of these checks.


Validation for this change: 184 JavaScript regressions (including existing header
contract tests), 19 workspace/filter/navigation tests, and 27 pinned-engine Python
tests passed. The provenance tests include a 525,600-index bulk association check
without timings or memory measurements. A 61-observation real-Pyodide browser flow
verified generated/custom correction and QC messages, ordered exact projections,
restore and reset. Focused lint passed; the full TypeScript check retains 21
existing aggregation/form errors and no Local diagnostics. Real server persistence
and real annual correction writes were not exercised because writes are out of scope.


Compact-message regression gate: 187 JavaScript tests, 19 Python workspace tests
and 31 pinned-engine scientific/provenance tests passed. Boundary cases include
120/121-byte operations, non-ASCII/newline rejection, 255/256-character backend
readiness, 512/513-byte application limits, configurable limits, legacy invalid
messages, and long exact parameters retained without truncation. Focused lint
passed; TypeScript retains 21 existing non-Local errors. No server writes,
benchmarks, scientific algorithm changes or additional audit history were added.
