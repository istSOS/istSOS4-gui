# Edit & QC (Local) — functional integration

Use **Edit & QC (Local)** in the application navigation or the contextual Local
button in the original editor's selection step. `/qc/local` receives the same
source, Datastream, UTC interval and display offset. Credentials, observations
and selection IDs never enter that URL. The old experimental page redirects here.

The local editor now supports full-workspace filters, full-resolution selection,
stored check selection, automatic historical QC, Step 3 value corrections and Step 4
human review, Review & Commit preparation and lossless Excel export. Persistence,
Undo/Redo, detailed audit and recovery remain disabled.
No results are written to SensorThings. Closing the workspace discards local work.
The production editor and Docker QC service remain operational and unchanged.

## Configuration and incremental loading

`ui/app/api/qc/local/observations/route.ts` authenticates reads through configured
sources, endpoint tokens and the primary cookie. Its `action: datastream` request
reads the selected Datastream and uses the original server `qcDatastream` parser.
This retrieves the same stored constraints, parameters, units and sampling
frequency as production QC. `runnableSlots` supplies the same default check
selection; `QcChecks` supplies the same availability, descriptions and controls.
Thresholds and windows remain the Datastream's read-only stored configuration,
exactly as in the original editor. No second configuration model/default recipe.

The selected interval is loaded in bounded pages with `$top=5000`,
`$select=@iot.id,phenomenonTime,result,resultQuality`, chronological ordering and
the existing inclusive temporal filter. Continuations stay on the configured
origin and exact collection; projection/order/filter are reapplied. Repeated
links, pages above 5,000 rows, responses above 8 MiB and failed reads fail the load.
Abort propagation and 30-second request timeouts remain in place.

Before the interval, the Worker loads at most `bufferSize - 1` preceding
observations, using the original `bufferSize`/sampling/window rules and existing
20,000-observation history limit. These private context rows are sorted together
with the interval inside Python; they are neither visible nor selectable nor QC
targets. They are fetched **once at load**, not when running QC. All subsequent
QC and filtering use the loaded Python workspace without SensorThings reloads.

## Ownership and exactness

`ui/public/experiments/pyodide-edit-qc/worker.js` owns the dedicated Pyodide runtime
and serializes Python calls. It reuses Pyodide 0.29.3, the validated scientific
packages and hash-checked patched wheels. The existing `pyodide-qc/engine.py` and
`historical.py` are loaded unchanged; no benchmark module or synthetic data is
loaded. First runtime startup requires the pinned CDN.

`workspace.py` retains the complete dataset in Python: exact UTF-8 row arena,
uint64 offsets, float64 numerical views, int64 UTC nanoseconds, uint32 quality
codes, boolean scope/selection arrays and a stable temporal index. Page chunks
concatenate once at finalization. Original IDs, timestamp strings, JSON number
tokens, null/missing fields and structured results remain intact. Closed intervals
plot at their end, naive timestamps mean UTC, duplicate instants retain stable
browse order, and invalid timestamps remain visible after valid rows. QC rejects
invalid or duplicate timestamps, matching the validated engine's requirements.

Working quality is a separate compact overlay. Source rows and original quality
never change. Last check outcomes/reasons and stale slots use typed arrays and
interned reason tables, not one Python draft dictionary per observation. Only
the current bounded chart/table rows acquire JavaScript draft objects for the
original comparison components. React/ECharts never receive the annual dataset,
a full list of filtered IDs, or a full selection list.

## Full-workspace filtering and selection

`qualityClassOf`, `failedChecks`, `needsAttention`, `fitsMask`, `humanStatus` and
other original TypeScript utilities classify each new raw quality value. Python
stores their classifications and applies typed predicate masks over **all** rows,
including values omitted from M4 and pages not displayed. Missing-value attention
and service-code rejection follow those same utilities; no Python QC decoder.

Filters include all, changed, selected, needs attention, failed/rejected, passed,
accepted, rejected and not reviewed. Counters reflect the complete loaded
interval. Chart, quality summaries and table use the same active mask. Changing
a filter selects its matches, matching the original `applyFilter` behavior.
An empty result clears the views. Catalog descriptions/precedence remain shared.

Selection lives in a Python bitmap. Individual clicks, checkbox changes, temporal
inputs and chart brushing operate on full-resolution observations. **Select all**
selects the whole interval; **Select all filtered** uses the complete active mask.
Table checkboxes still offer page-level selection. Clear selection does not
materialize IDs. Only count, temporal extent, first visible selected position and
visible marker/checkbox states return to React. Range/selection navigation and
120 ms debounced zoom reject obsolete responses.

## Transactional automatic QC

`local_qc.py` is an adapter around the unchanged validated `engine.preview` and
`historical.newest_bad`, not a scientific implementation. Each bounded target
core includes its `n-1` preceding observations. This preserves the original
newest-of-buffer semantics at every core boundary, including irregular time axes
and missing values. A target whose n-row history spans its window already has
all eligible rolling coverage in that halo; otherwise the original engine
reports insufficient history. Sparse selected targets split into bounded cores
rather than constructing a frame spanning the whole annual interval.

Run selected uses the Python selection over the loaded interval. Run all checks
the whole interval independently of the display filter, exactly as the original
`qcCheckTargets('all')`. Only the selected stored slots run. For valid working
masks, only the data-state and executed check pairs are updated using the existing
`engine.set_slot`; unexecuted check pairs and human decisions survive, including
missing results. Unknown flags use the original engine's explicit repair rules;
original source flags remain available for comparison. Numerically unchanged
flags keep their source representation, matching `commitDrafts` normalization.

Every batch writes to staged quality/stale/outcome arrays. No live flags change
until all batches and shared quality classification complete. Derived filter
masks/counters are also prepared before the publication point. Parameter errors,
unexpected batch failures, classification errors, counter-preparation errors
and cancellation discard staging and retain the loaded workspace and prior
working flags. Cancellation is checked between bounded scientific calls and
while awaiting classification; it does not depend on Python interrupts.

The validated engine's per-observation **not run** outcomes (insufficient history,
coverage or an unevaluable individual buffer) remain explicit not-run results,
never false passes. They are part of a completed scientific result, distinct
from a failed transaction. Parameter/runtime failures reported for a whole check
abort the job. Progress reports staged/total observations; completion refreshes
charts, exact pages, summaries and counters. Repair warnings are shown separately
from failures. No audit history, undo stack or result export is created.

## Shared UI and Worker protocol

The local page reuses `QcGraph`, `QcTable`, `ObservationTable`, `QcChecks`,
`QcButton`, `UtcDateRangeInputs`, translations and quality explanations. Original
and working quality strips stay separate. M4 remains viewport dependent at about
4,000 numerical points per series, with conservative gap separators; close zoom
returns exact observations. Exact table pages retain the original 25-row format.

Requests are `{id, type, payload}`, responses `{id, type, result}`:

| Operation | Responsibility |
| --- | --- |
| `load` | Runtime, stored configuration, private history and incremental interval loading |
| `quality-decoded` | Reply to bounded `quality-values` requests with original helper interpretations |
| `series`, `page` | Bounded filtered original/working views, visible selection and draft overlays |
| `filter` | Full-resolution predicate, counters and matching selection |
| `select` | Individual, interval, all, filtered or bounded add/remove selection |
| `qc` | Begin staging, evaluate bounded historical cores, classify and commit atomically |
| `cancel` | Abort load or QC; QC cancellation retains the workspace |
| `release` | Release the Python workspace before terminating its Worker |

Cancellation, classification replies and ping are handled outside the serialized
Python queue. Load cancellation, close and navigation dispose the Worker.

## Focused regression tests (no benchmarks)

With NumPy/pandas in a local test environment, from the repository root:

```sh
python experiments/pyodide-edit-qc/test_workspace.py
python experiments/pyodide-edit-qc/test_filters.py
cd ui
node --test features/qc-local/lib/*.test.cjs \
  app/api/qc/local/observations/route.test.cjs \
  features/observations/components/ObservationTable.test.cjs
npm run test:qc
```

`test_filters.py` invokes the actual shared TypeScript classifier through the
installed Node/TypeScript environment. It verifies matches outside the first
page and M4 samples, empty filters, counters, selection and hidden context rows.

Scientific fixtures reuse the existing pinned QC image read-only:

```sh
docker run --rm --network none -e PYTHONDONTWRITEBYTECODE=1 \
  -v "$PWD:/workspace:ro" --entrypoint python istsos4-gui-saqc:latest \
  -W ignore::DeprecationWarning /workspace/experiments/pyodide-edit-qc/test_local_qc.py
```

They compare all supported check families and outcomes against the validated
preview, including historical/core boundaries, irregular timestamps, missing
values, selected slots, human decisions, source representation, full-scope runs,
cancellation, incomplete commits, injected failures and failed commit preparation.

The optional `functional-smoke.cjs` uses the existing loopback mock and an isolated
Chrome on port 9231, with a temporary GUI on port 3011. It loads only **61 rows**
and asserts real Pyodide QC, checked defaults, flags, filters, counters and
selection. It records no timings, memory figures or comparative measurements.
The mock handles the same stored Datastream configuration and preceding-history
queries. Do not point this fixture at production sources or overwrite their config.

Real Datastream validation remains a manual check. No new annual or performance
benchmark was run. Existing performance reports are historical, predating this
functional integration.


### Local validation workbench UI

The closed-by-default Checks panel uses the stored definitions, parameters and
slot numbers. All runnable configured checks start selected; check selection is
an execution preference for this workspace only. Unsupported definitions remain
visible and unavailable. Both selected/all execution actions are disabled when
no check is selected.

The chart defaults to 450px on desktop and 320px on small screens and remains
resizable. Table filters only filter the table: selection, zoom and surrounding
chart context are preserved. Selection is ordered first in the Python table
projection before pagination, with chronological order inside both groups.
Bounded selected samples supplement M4 to keep selection markers visible.
The compact quality overview counts the full loaded interval using the same
quality classifications as the bands. Navigation occupies normal document flow,
and the table retains its sticky header with locally pinned timestamps.

Focused UX regressions: 156 JavaScript tests and 14 Python workspace/filter tests
passed. The small real-Pyodide browser fixture checks compact check controls,
QC execution and selection, desktop/mobile chart sizing, sticky table cells and
non-overlapping navigation. No performance benchmark is part of these checks.


The quality overview now offers full-dataset (default) and visible-interval
scopes. Statistics and category selection run in Python, independently of the
table filter; changing scope does not change selection. The four primary classes
are always shown. Other existing classes remain visible when present, preserving
unknown, stale and human-review semantics. A changed-observation shortcut uses
the same scope. The proportional bar uses these disjoint quality counts.

Quality control has a collapsed Configure checks panel, with select-all inside.
The table toolbar contains selection, filtering and an interval popover. A Local
chart adapter installs a confined, non-interactive tooltip through ECharts' public
API without modifying the original chart. It shows exact sampled observations,
shared quality decoding, changed flags and decimal differences without rounding
source tokens; synthetic separators never receive observation tooltips.

A small browser check also verified scope-independent selection, scoped category
selection, stable zoom, interval application and compact tooltip confinement.
Real Datastream testing remains manual; no new annual run or benchmark was added.


## Step 3A — corrections and systematic human inspection

Step 3 reuses the same mounted chart, Python workspace, selection and table.
Returning to Step 2 preserves draft values, flags and zoom. No API observation
reload is required for correction, navigation or manual QC revalidation.

Browse time series is the default mode, initially seven days. First, previous,
next, last, direct fixed-offset date/time navigation, presets 1h/6h/24h/3d/7d/14d/
30d and custom hours are available. Optional overlap must be shorter than the
inspection window. The table follows the visible inspection interval while
retaining its independent category filter and selected-first ordering. Free
zooming, panning and annual reset continue to work. Switching modes itself only
changes the control preference; it never selects or modifies observations.

Navigate issues queries the full workspace for failed, pending, changed or
selected observations. Its focused observation is separate from selection,
receives an orange chart marker and exact contextual data, and can be explicitly
selected. A table filter may exclude the focused observation; its exact timestamp
and value remain displayed in the navigator. Clear that filter to inspect its row.
Corrections are never restricted to automatic failures, including passed and
unknown-quality observations.

`corrections.py` operates only on the primary workspace. Set value, offset,
linear calibration and restore original all require Preview before Apply.
Decimal source/parameter tokens are retained exactly; NumPy float64 remains the
scientific plotting/QC representation. Arithmetic skips missing/invalid results;
explicit Set value can fill them. Finite parameters are bounded to 1000 digits
and float64 exponent range; overflow and reserved missing sentinels are skipped.
Preview retains proposed values and quality changes inside Python and returns
only summaries and bounded chart samples. Original, working and proposed extrema
participate in M4. Source values/identities/timestamps/flags remain immutable.

Apply checks the workspace and selection revisions, stages decoded quality and
all derived counters, then publishes once. Cancellation, stale previews and
failed preparation publish nothing. Reset needs explicit confirmation and restores
all source values/flags while preserving navigation, filters and selection.
Minimal session provenance records operation, exact parameters, stable primary
indices, affected count, UTC timestamp and revision. It stores no before/after
history. Future reference datasets can remain read-only separate workspaces;
no reference loading/alignment/substitution has been implemented.

Quality conventions match the original editor: modified numerical values become
filled/corrected, affected automatic check pairs become pending, and human review
of a touched value is cleared. Pointwise Range/NAN checks only depend on touched
observations. Other validated historical checks conservatively invalidate the
next n-1 observations, using the same n-row bound as the validated local QC engine
(including startup/statistical effects). Unsupported/centred checks, or ambiguous
invalid/duplicate timestamps, conservatively invalidate the full loaded interval
for those checks. The preview reports conservative slots. Unaffected pairs stay
intact. Unknown source flags remain exact and use the existing qualityPending
metadata until stored QC repairs them. Restoring an original value restores its
data state without resurrecting checks invalidated by neighbouring draft edits.
Manual Run selected/Run all revalidates working values; there is no automatic run.

Focused proof includes correction/navigation unit fixtures, transaction failures,
missing values, long decimals, neighbour invalidation, unknown quality repair,
M4 original/draft/proposed extrema and workspace release. `correction-smoke.cjs`
uses native Chrome input and the 61-row mock to exercise Step 3, correction of a
passed observation, preview/apply, stale-selection rejection, restore, Step 2 QC
and confirmed reset without refetching observations. No benchmark was run; real
annual Datastream validation remains manual.


Step 3A verification: **164 JavaScript regressions**, **19 Python workspace/filter/
navigation tests**, and **17 pinned-engine scientific tests** (9 corrections + 8
existing QC tests) passed, together with the real-Pyodide 61-row browser flow.
Focused lint passed. The full TypeScript check still reports 21 pre-existing
aggregation/form errors, with no diagnostics in the Local module.


## Observation commit messages and persistence preparation

Each correction preview now provides a generated operation message, editable
before Apply. QC opens a compact message dialog before execution; its default
comes from the selected stored checks, parameters and scope inside Python.
Successful correction/QC publication atomically associates that message with all
affected observations, including dependencies. Preview/cancel/failure adds no
records; reset clears all draft provenance. The exact read-only persistence
projection omits observations whose final result/flags match the source.

See [VERSIONING.md](VERSIONING.md) for the inspected backend PATCH/header contract,
role restrictions, compact association layout and bounded Python read interface.
There are no PATCH requests, server commits or database writes in this stage.


Commit-message policy: individual messages accept at most 120 printable ASCII
bytes, with visible edit counters. Combined messages use `; ` in operation order,
recommend 256 bytes and default to a configurable 512-byte application limit
(`NEXT_PUBLIC_LOCAL_QC_COMBINED_MESSAGE_LIMIT`). The inspected backend's
VARCHAR(255) is stricter; the read-only projection flags either violation and
preserves all text/operations for resolution before future persistence. No
messages are truncated and no scientific flags or algorithms are changed.

## Step 3B — advanced corrections and targeted revalidation

All new calculations, flags, preview arrays, dependency tracking and provenance
remain in `corrections.py`, `workspace.py` and `local_qc.py` inside the dedicated
Pyodide Worker. React sends parameters and renders bounded projections. Neither
the original editor, validated engine nor Docker service is changed or called by
the Local editor. No observation PATCH is sent.

The existing correction dialog now offers:

- **Interpolate**: selected existing observations, including null results, use
  elapsed timestamp differences between finite unselected working anchors. Automatic
  anchors use the nearest finite unselected draft values, including private history,
  without excluding QC failures or pending checks. A passed-automatic-QC-only mode
  is optional; duplicate-time anchors remain excluded. Optional explicit left/right timestamp pairs override
  automatic anchors for disjoint intervals. Selected timestamps outside both
  anchors, ambiguous timestamps and gaps exceeding an optionally configured anchor-to-anchor
  duration are skipped with reason counts and up to 25 exact observation examples.
  No extrapolation or creation of absent timestamps occurs.
- **Drift correction**: adds the linearly varying initial/final offset only to
  selected finite observations within the supplied interval. The end must follow
  the start. Actual nanosecond elapsed time is used, preserving temporal variability.
  Exact Decimal proposals are displayed through the existing Original/Draft/Proposed
  chart projection; immutable original tokens remain available for comparison.
- **Set missing**: stores an explicit null result, clears human review and invalidates
  dependent checks. It does not delete observations.
- **Reject (human review)**: preserves the result and automatic checks, setting the
  existing human-review pair to rejected (2). It introduces no new data-state bits.
  Unknown non-null source masks cannot be safely reviewed and are reported as skipped.

Every operation uses the existing revision/selection-checked atomic preview/apply
and mandatory compact commit-message registry. Preview, cancellation and failed
publication leave values, pending pairs and provenance unchanged.

### Run affected and dependency limits

A compact uint8 pending-check bitmap per observation lives only in Python. It is
initialized from the shared quality classifications and updated with correction
invalidation. **Run affected** evaluates only pending observation/check pairs for
currently selected runnable checks, in bounded cores with the validated preceding
`n-1` history halo. Separate check batches merge onto staged masks so one check
cannot overwrite another check's staged result. A successful job publishes flags,
pending pairs, counters and provenance together. Cancellation/failure publishes none.

The toolbar reports pending observations/checks and the pairs excluded by the check
selector. Unsupported checks are excluded and remain pending. Outcomes without a
successful scientific evaluation (missing result, insufficient history/coverage,
or unavailable SaQC buffer) remain pending, with the engine's reason in the table.
Run affected may therefore leave pending work even with all runnable checks selected.

Pointwise range/NAN invalidation affects edited rows only. Validated trailing checks
use both their own strict elapsed window and the validated `n`-row dependency bound.
Unsupported, centred or temporally ambiguous dependencies remain conservatively
invalidated across the primary interval. Centred checks have no newly invented local
execution path. Only context already loaded in the workspace is used; absent earlier
history cannot be manufactured and is never treated as a passing check. No refetch
is performed for corrections or QC.

Focused validation includes `test_advanced_corrections.py` plus the existing
correction, provenance, scientific adapter, Worker, navigation and UI regressions.
`correction-smoke.cjs` also exercises the new dialogs and Run affected in real
Pyodide over the existing 61-row paginated fixture. No new benchmark or real annual
Datastream measurement is part of Step 3B.

Step 3B verification: **41 pinned-engine scientific/provenance tests**, **19 Python
workspace/filter/navigation tests**, and the real-Pyodide browser smoke passed.
**188 focused UI/Worker/original-editor regressions** and focused lint passed.
The full TypeScript check still reports the same 21 pre-existing aggregation/form
errors; no Local editor errors were reported. Original-editor and Docker/validated
engine file hashes match the pre-Step-3B snapshot.

## Integrated QC latency investigation

See [QC-LATENCY.md](QC-LATENCY.md) for the focused 2,000-observation before/after
measurements, pipeline trace, batching optimization and regression evidence.
Temporary timing hooks were confined to an isolated application copy; the GUI
contains no diagnostic controls or performance instrumentation.

## Check-specific QC execution

[QC-CHECK-STRATEGIES.md](QC-CHECK-STRATEGIES.md) documents verified direct/rolling
paths, scientifically necessary historical fallbacks and individual 2,000-observation
integrated timings. It supersedes the earlier all-checks-buffered strategy.

## Interpolation anchor policy

[INTERPOLATION-ANCHORS.md](INTERPOLATION-ANCHORS.md) documents the reproduced
QC-filtering failure, nearest-finite default, optional passed-only automatic mode,
manual overrides, optional gap and bounded human-readable anchor preview. This
supersedes the strict anchor eligibility described in the original Step 3B notes.

## Reference Datastreams (Step 3C)

The correction workspace now supports two immutable references, bounded overlays,
Python temporal alignment and atomic reference-based corrections. See
[REFERENCE-DATASTREAMS.md](REFERENCE-DATASTREAMS.md) for eligibility, alignment,
compatibility restrictions and focused regression coverage.

## Human review (Step 4)

The fourth step now supports independent human acceptance/rejection/reset, scoped
review summaries/bands and conservative bulk window review through the same
Python workspace and commit-message flow. See [HUMAN-REVIEW.md](HUMAN-REVIEW.md)
for exact bitmask semantics, bulk policy, invalidation and limitations.


## Review & Commit (Step 5A)

The final step now reviews effective changes, exact upload counts and header-safe
message groups, edits underlying operation messages, and exports modified/all
primary observations to Excel. Future persistence remains disabled. See
[REVIEW-COMMIT.md](REVIEW-COMMIT.md) for the verified BulkObservations contract,
component-level effective provenance, workbook format, importer limitations and
annual functional regression coverage.

## Versioned persistence (Step 5B)

Commit is now enabled with confirmation, sequential bounded requests, preflight,
mandatory readback and Python-owned baseline reconciliation. See
[PERSISTENCE.md](PERSISTENCE.md) for verified guarantees, concurrency limitations,
retry rules and mock-only validation. This supersedes earlier no-PATCH stage notes.
