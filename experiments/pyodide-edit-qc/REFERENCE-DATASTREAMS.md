# Step 3C — Reference Datastreams

The correction step accepts two read-only reference Datastreams from the existing
configured-source catalogue. The same authentication and bounded observation
endpoint loads each reference over the primary selected UTC extent: `$top=5000`,
minimal `$select`, ascending timestamps and `@iot.nextLink`. Loading can be
cancelled independently without losing the primary workspace or published
references. Removing a reference disposes its Python arrays and raw row arena.
Resetting primary drafts keeps the references; closing releases everything.

## Ownership and eligibility

`references.py` owns immutable stores, timestamp alignment and numerical proposals.
It reuses workspace ingestion, exact raw JSON tokens and stable timestamp indexing.
There are no editable copies of reference datasets. JavaScript holds only metadata,
progress, bounded plot points and a maximum of 25 preview input examples. The Worker
loads this module into the existing Pyodide runtime; no Docker QC request is made.

Loading requires verifiable matching ObservedProperty definitions (or identical
property IDs in the same source) and matching unit symbols/definitions. When unit
definitions are absent, provided names must agree. Unverifiable or incompatible
references are rejected; no conversion or cross-property substitution is attempted.
This deliberately conservative policy can reject scientifically compatible streams
whose source metadata are incomplete or use different identifiers.

Finite numerical values are eligible by default, including failed/partially checked
values. An optional automatic-QC-passed filter uses the original shared decoder's
`automaticPassed` classification for that reference's own configured checks.
Primary draft inclusion is off by default and is available only for mean/median.
The QC filter applies to reference inputs. Preview reports source identities,
quality-category counts, matching failures, eligible input counts and exact decimal
proposals; chart previews remain bounded.

## Alignment rules

- Exact (default): one reference observation at precisely the same UTC nanosecond.
- Nearest: explicit non-negative tolerance in seconds; equal-distance ties are
  unmatched. The closest observation must itself be eligible; missing/QC-excluded
  values do not silently redirect matching to another observation.
- Linear: nearest eligible unique anchors on both sides, using elapsed nanoseconds
  and Decimal arithmetic. Exact eligible matches are used directly. The optional
  maximum gap applies to the full anchor-to-anchor interval.

No method extrapolates beyond the reference temporal extent. Duplicate reference
instants are ambiguous: exact/nearest matches are rejected, and duplicates are
excluded as linear anchors. Linear alignment can bridge missing/QC-excluded rows
when surrounding eligible anchors exist and the configured gap permits it. Invalid
timestamps remain in exact storage and counts but cannot provide alignment anchors.
No observations are created for absent timestamps.

Replace/calibrated substitution uses one reference. Mean/median accepts either or
both references and optionally primary draft; the configured minimum valid inputs
is enforced per target. Unmatched targets stay unchanged. Decimal values remain
exact in draft tokens; plotting and SaQC retain the existing float64 numerical view.

## Atomicity and provenance

Proposals reuse `Correction`: immutable originals, stale revision/selection checks,
explicit Apply, existing dependency invalidation, human-review invalidation and the
compact operation registry. Reference add/remove invalidates outstanding previews.
Only primary target values and existing QC dependency state may change on Apply.
Default editable ASCII messages identify reference sources/Datastreams and method;
long defaults explicitly refer to complete IDs/parameters retained in the registry,
following the existing 120-byte operation policy. Combined-message limits remain
unchanged. No persistence, Undo/Redo or additional audit history is implemented.

Existing conservative QC dependency boundaries and unavailable-context behavior
are unchanged (see `QC-CHECK-STRATEGIES.md`). References supply correction inputs,
not historical primary QC context.

## Focused verification

`test_references.py` covers incremental loading, exact large observation IDs,
immutability, compatibility rejection, independent cancellation/disposal, timestamp
boundaries, missing values, duplicates, ties, tolerance/gap units, QC eligibility,
Decimal calibration, mean/median/minimum inputs, selected-only Apply, provenance,
reset/release, stale previews and bounded chart spikes/gaps. Existing correction,
QC and provenance scientific suites also run in the pinned offline SaQC image.
Worker/UI tests cover paginated reference retrieval, runtime reuse, cancellation,
reference controls, primary-excluded correction defaults and silent chart series.
No additional benchmarks or real-source annual rerun were performed.
