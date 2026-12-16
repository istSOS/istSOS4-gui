# Step 5B — Versioned bulk persistence

The Local editor now submits the Python-owned effective projection through the
existing authenticated server-action infrastructure. No new backend endpoint,
scientific processing in TypeScript, or reference writes are introduced.

## Verified contract

Inspected istSOS4 checkout `afab7569820e5948a453c80704e4b0d0e1cc224b`:

- `api/app/v1/endpoints/update/bulk_observation.py`: PATCH
  `/v1.1/BulkObservations`, list of `{Datastream:{"@iot.id":integer},
  components:["@iot.id",...],dataArray:[[...]]}`. IDs are unique across sets.
  Local emits only changed `result` and/or `resultQuality`; phenomenonTime is
  unsupported. Observation IDs are forwarded as exact JSON integers. Numerical
  results are emitted as round-trip-safe binary64 JSON numbers.
- `update/functions.py:set_commit` and `models/commit.py`: one `commit-message`
  header per request, stored in a 255-character column. Printable ASCII makes
  this a 255-byte ceiling. Interactive uploads reject QC-service identities,
  which cannot supply this header. Configured-source authentication is reused;
  the backend verifies tokens and enforces actual row-level permissions.
- Each request creates one Commit in one database transaction; exceptions roll
  it back. Success is HTTP 200 with no body. However, affected-row counts are not
  verified: row permissions can silently skip requested updates. Therefore every
  successful request receives mandatory observation/version readback. Only exact
  matching final rows are confirmed; other rows remain unresolved.
- No documented backend body/row limit was found. Local application bounds are
  100 rows and 256 KiB per sequential PATCH, adapting batches to body size.
  Responses are bounded to 8 MiB; requests time out after 30 seconds. Initial
  batch counts are estimates when byte splitting is needed.
- `utils/utils.py:coerce_result` and `get_result_type_and_column` route numeric
  results to `resultNumber` (float8), and readback serializes that column via
  `to_jsonb`. Review & Commit blocks unsupported result types, including null,
  and numbers outside the finite float8 range. Draft Decimal tokens remain
  available for review and Excel export.

## Guarantees and limits

Python freezes the projection and blocks conflicting draft/provenance changes.
Payload readiness validates every planned row before the workspace is frozen and
reports the IDs of unsupported rows. Every batch gets a fresh baseline comparison
of identifiers, results, quality, timestamp semantics and available version
metadata. Numeric results compare as exact binary64 values in the projection,
preflight and readback, so alternate spellings of one value compare equal while
adjacent floats conflict. Quality and identifiers retain exact comparison.
Initial version capture is attempted during
loading, with minimal-field fallback for incompatible retrieval servers. Fresh
version metadata is mandatory before writes; disabled/unavailable versioning
blocks persistence. Source observation-type changes also block continuation.

The API has no verified ETag/If-Match, compare-and-swap, idempotency key or request
receipt. Preflight cannot prevent a concurrent change between GET and PATCH.
The confirmation explicitly acknowledges this race; changes are never merged.

Stop finishes the active request/readback and schedules no further batches.
Confirmed rows are never resent. Known validation/authentication failures require
fresh baseline verification before retry. Network loss, timeout and server errors
are ambiguous: no blind retry. Explicit reconciliation reads server states and
adopts exact draft matches into the persisted baseline, reported separately as
reconciled rather than attributed to our request. An original-state match cannot
prove rollback or exclude an in-flight write, so it remains uncertain. Uncertain
sessions cannot be finished/unfrozen. Keep the workspace/tab open for resolution;
there is no persistent session recovery. Local workflow navigation is blocked and
browser unloading warns; external SPA navigation is not globally intercepted.

The immutable session original, latest confirmed baseline and current draft are
separate. Confirmation advances only the affected baseline and provenance cutoff;
unpersisted changes and pending QC remain. Subsequent commits contain only new or
remaining effective changes. Reset returns to the latest baseline, retaining
unresolved QC inferred from its flags. Original chart comparisons remain intact.
Excel export remains independent and complete export includes final working rows.

## Validation

Mocked transport tests cover exact raw bodies/headers, source authentication,
permissions, bounds and ambiguous failures. Python protocol tests cover grouping,
baseline reconciliation, human-only and QC-only changes, combined corrections,
conflicts/deletion/version changes, partial row updates, stop/resume, safe retry,
uncertainty and reset. The annual mock test processes 525,600 observations in
5,256 bounded sequential batches with unique submissions and zero remaining
upload count. No production or disposable-datastream writes were performed.

Manual integration still needs an explicitly authorized disposable versioned
Datastream: verify deployment permissions, readback visibility, server error
behaviour and resulting Commit records. Do not use production data for this test.

Final focused validation: 225 JavaScript tests passed; 113 Python scientific/
workspace/persistence tests plus two actual readonly backend parser/import tests
passed, and the separate annual mocked test passed. Focused ESLint is clean.
Repository TypeScript checking still reports 21 existing aggregation/form errors,
with no Local editor or persistence diagnostics.
