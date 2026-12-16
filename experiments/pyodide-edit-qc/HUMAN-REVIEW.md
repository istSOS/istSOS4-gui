# Step 4 — Human review

The Local editor reuses its single chart, table, Python selection, references,
filters and browsing context across Inspect quality, Correct values and Human
review. Human review hides interval controls, reference management/overlays and QC execution
boxes; these remain available in the earlier steps. Its table is not restricted to
the correction inspection window. The fifth persistence/export step remains disabled. No HTTP writes or
Docker QC calls are introduced.

## Exact bitmask semantics

The original `bitmask.ts` / `model.reviewHuman` conventions are authoritative:
slot 0 is data state, slots 1..N are configured automatic checks, and slot N+1
is human review, with N from the stored Datastream configuration (0..4).
Human states are `00` not reviewed, `10` rejected and `11` accepted; `01` is
reserved. Python uses the existing `engine.set_slot` helper to change only that
pair. Human acceptance never changes automatic failures; rejection is permitted
after all automatic checks pass. Numerical values and data-state bits stay exact.

An explicit review of absent/null quality follows the original editor: initialize
the data pair to raw (`11`) for finite values or missing (`00`) for missing values,
then set the human pair. Resetting an already not-reviewed absent/null flag is a
no-op. Non-null unknown/catalog/reserved encodings are skipped with a reason,
without reinterpreting or overwriting them. Run stored QC to repair those flags
before review. Service-code layouts do not expose bitmask review actions.
Zero-check bitmask layouts allow explicit review, but never count as automatically
passed for bulk acceptance.

`classifyQuality` continues to use the original decoder and supplies independent
human and automatic classifications to Python. The automatic overview/bands now
show automatic outcomes without letting an accepted/rejected human pair hide
them. The human overview and third band display independent review states.
Tooltips and table retain the original quality descriptions and original/draft
comparisons.

## Explicit and bulk acceptance policy

Selected actions accept, reject or reset the Python selection, independently of
the chart viewport and table filter. Accepting failed, incomplete, pending or
missing observations requires an extra confirmation checkbox, in addition to
preview/Apply and the editable commit message. Pending QC counts are warned about
for review actions; accepting or rejecting never clears pending/stale checks.

Accept automatically passed targets the full primary dataset and preserves previous
rejections, pending/stale revalidation, missing results and incomplete/failed QC.

**Accept all except no data** also targets the full primary dataset, independently
of selection, viewport and table filters. It excludes missing/non-finite/sentinel
results and observations explicitly carrying the missing data-state pair. It can
accept failed/incomplete/pending QC and prior human rejections, with the override
confirmation checkbox. Unknown non-null quality encodings remain unchanged and
are reported as skipped rather than being reinterpreted. Numerical values, data
state and automatic flags/pending requirements remain unchanged. Already accepted
observations are reported as unchanged.

Every action uses the existing count/scope preview, editable header-safe commit
message and explicit Apply. Interval acceptance/navigation remains supported by
the internal engine for compatibility but is no longer displayed in Human review.

## Atomicity, invalidation and provenance

`review.py` prepares only a working quality overlay and reuses the existing
`Preview.commit`, classification handshake and operation registry. Values,
originals, selection, pending checks and references stay unchanged. Cancellation,
invalid messages, failed classification or stale previews publish neither review
flags nor provenance. Returning a final observation to its original persisted
state removes it from the existing persistence projection, while retaining the
compact internal operation sequence. Complete workspace reset restores original
review states and clears draft provenance; references remain read-only.

Numerical corrections already clear review on directly corrected observations.
This step also clears prior **acceptance** on indirectly affected observations
when check dependencies are invalidated. Indirect rejection remains intact.
Successful automatic revalidation does not automatically reinstate a human
approval invalidated by a correction. Those quality changes participate in the
same correction/dependency provenance associations. Scientific check algorithms
and dependency boundaries are unchanged.

Defaults are `Human accepted`, `Human rejected`, `Review reset`,
`Human accepted automatically passed` and `Human accepted all except no data`
(with the legacy interval default retained internally). Messages use
the same editable 120-byte printable-ASCII policy, chronological combined-message
policy and verified backend storage constraints described in `VERSIONING.md`.
No new audit log, Undo/Redo or persistence path is added.

## Annual chart and verification

Full-resolution review lives in Python. Each existing temporal downsampling bucket
also carries human-state counts. The band is teal only for uniformly accepted
buckets, yellow for mixtures, grey for uniformly not reviewed and red whenever
any rejection exists (including a single isolated rejection). Unknown states use
the existing unknown colour. Bucket colours are conservative summaries, never
exact observations; the band is excluded from exact numerical tooltips. The
existing automatic original/draft bands, selection and reference series remain.

Focused tests cover shared decoding, selected/bulk scope, preserved failed bits,
missing/unknown flags, null initialization, zero/four-check layouts, pending QC,
indirect approval invalidation, cancellation/failure, stale view/selection,
restoration/reset, no-change advancement, provenance, category selection,
selected-first pagination, isolated rejections, mixed buckets and UI confirmation.
Existing correction/reference/QC regressions are included. No new benchmarks or
real annual retrieval were run; real-Datastream manual validation remains needed.
