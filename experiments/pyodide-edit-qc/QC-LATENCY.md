# Integrated Local QC latency investigation — 11 December 2026

The integrated editor's Run all action dropped from **11.018 s to 3.107 s**
(mean of two runs per version, **71.8% less time / 3.55× faster**). From the
QC request to the final chart/table/overview response, the mean dropped from
**11.316 s to 3.296 s**. These are a small controlled investigation, not a
prediction for every Datastream or an annual-data benchmark.

## Method

An isolated copy of the actual Next.js Local editor, its authenticated retrieval
route, dedicated Worker, Python workspace and pinned Pyodide/SaQC environment
processed 2,000 primary one-minute observations plus 62 preceding observations.
The existing reproducible SensorThings mock supplied the data; real user data
were not accessed. Stored checks were range (-20..40), constants (60min,
thresh=0, min_periods=40), and standard trailing Z-score (60min, thresh=3,
center=false, min_periods=40). The original configured historical buffer was
63 observations. Both versions used the same browser, dataset and check settings.

Each version loaded a fresh workspace, then executed Run all twice through the
GUI. The first run included initial QC module use and new-quality classification;
the second reused the same workspace/flags. Runtime/package download and initial
observation loading are excluded from the reported QC times. Chrome ran headless
with Next.js development mode, without CPU throttling. Temporary Python timers
separated input preparation, SaQC construction, individual check execution,
flags and provenance. Worker-call timers separated Python method execution from
bridge/serialization overhead. Temporary browser hooks counted requests and chart
option effects. No diagnostic UI was introduced. All instrumentation was removed
from the temporary application after the measurements.

[Raw measurements](results/qc-latency-2000.json) retain both runs, configuration,
message sequences and scientific-result digests. No complete observation dataset
was copied to JavaScript for timing or equivalence comparison.

## Measurements

Times below are milliseconds, averaged over the two runs. Rows are **not all
additive**: engine preview includes SaQC input, initialization, computation and
historical-buffer preparation/verification. Per-check times include scientific
calls made for parameter validation and the unchanged historical-equivalence
samples, as well as the target-buffer calls.

| Phase | Before | After |
|---|---:|---:|
| QC request → completion received | 11,017.6 | 3,107.0 |
| Worker QC orchestration | 10,985.4 | 3,086.0 |
| JS↔Python call/serialization overhead, summed | 6.0 | 7.2 |
| Python target/staging initialization | 2.2 | 2.2 |
| Target/context row preparation | 22.5 | 69.5 |
| SaQC pandas input preparation | 281.4 | 74.3 |
| SaQC object construction | 571.7 | 153.4 |
| Range computation, including verification calls | 2,066.2 | 545.5 |
| Constants computation, including verification calls | 3,469.8 | 936.5 |
| Z-score computation, including verification calls | 3,704.3 | 964.4 |
| Engine preview total | 10,921.6 | 2,957.6 |
| Quality/outcome/pending-state updates | 12.3 | 22.9 |
| Commit-message provenance staging | 0.5 | 0.4 |
| Chart projection, Python time per request | 149.4 | 149.1 |
| Table page, Python time per request | 3.6 | 4.1 |
| Quality overview, Python time per request | 0.3 | 0.2 |
| QC request → final view-data response | 11,315.5 | 3,296.5 |

The end-to-end figures include message scheduling/classification; the bridge row
measures calls and serialization, not a pure isolated postMessage microbenchmark.
View-data completion measures returned projections, not the browser's final paint.
Observed QC round trips were 11.079/10.956 s before and 3.149/3.065 s after.

## Bottlenecks and changes

1. **Repeated historical/SaQC setup dominated.** Previously each 512-target core
   executed every selected check, repeating the validated engine's parameter
   probe and historical sample comparisons. There were **432 SaQC calls per
   check**, or 1,296 total. `local_qc.Job` now uses the existing per-check target
   grouping for all scopes, with cores capped at **2,048 targets and the existing
   2,000,000 historical-buffer-row budget**. Each Worker step runs one check.
   This measured workload needs **114 calls per check**, or 342 total. The
   scientific functions, parameters, full historical buffers, sampling validation,
   individual-buffer fallback and engine files are unchanged. Preparing context
   and merging flags once per check increases their small overhead; avoiding
   repeated SaQC/scientific verification work saves approximately eight seconds.
2. **Progress reapplied chart options unnecessarily.** LocalQcGraph's effect had
   no dependency list, so parent status changes rebuilt its row map and reapplied
   ECharts focus/tooltip options. It now depends on actual presentation inputs.
   Option effects fell from **10/8 to 2/3** per measured run. The shared original
   chart and its interaction handlers are unchanged. No table/summary queries
   occur in response to QC progress.
3. **A pending zoom timer could queue a redundant chart query during QC.** View
   invalidation now cancels the debounce timer before starting work. The first
   baseline run issued two series requests; optimized runs issued one each.
   Each successful run still refreshes its table and quality overview once.
4. **Full-workspace Python dictionary lookups for masks were unnecessary.**
   Staging now builds a small per-quality-code NumPy lookup, then indexes it with
   the existing compact quality-code array. Initialization no longer repeats
   dictionary lookups for each observation.

## Pipeline and safety checks

- Runtime initialization is guarded by the existing Worker `pyodide` instance;
  libraries, wheels and Python modules are reused. A regression executes QC twice
  and checks exactly one runtime/package load and no new observation retrieval.
- QC reads existing Python values directly. Only bounded target cores and their
  preceding `n-1` history halo become engine rows. `n` still follows all stored
  configured windows exactly as in the validated engine. There is no data refetch.
- Original observation values, timestamps and identifiers are untouched. No
  full values/DataFrame copy is added. Compact flag/outcome arrays and provenance
  heads remain staged copies because atomic cancellation/publication requires them.
- Python↔JavaScript traffic during QC contains progress and distinct quality tokens,
  not observations. Bounded chart/table projections are requested after completion.
- One-check steps retain cancellation checkpoints and transactional publication.
  The longest measured blocking Python step decreased from **2.917 s to 1.173 s**.
  A single scientific call remains non-interruptible until its existing checkpoint;
  expensive fallback checks can still take longer than this fixture.
- Both versions/runs produced the same digest over every working quality token,
  pending/stale pair, outcome state and outcome reason. Both retained two missing
  observations as pending and marked 1,998 observations passed.
- Focused scientific tests cover every supported check, missing/irregular data,
  independent-buffer fallback, cross-core context, selected/affected scopes,
  staged multi-check merging, cancellation, failure, restoration and provenance.
  Original editor and Docker/validated-engine hashes match the pre-change snapshot.

Validation: **42 Python scientific/provenance tests**, **190 JavaScript Local and
original-editor regression tests**, and focused ESLint passed. Added regressions
verify one-check cores, unchanged results/context, atomic cancellation, runtime
reuse and no chart option/zoom updates on progress-only parent renders.

The full TypeScript check still reports the same 21 pre-existing aggregation/form
errors and no Local editor errors. Real Datastream timing and other check/window
configurations remain unmeasured; no additional dependencies or GUI controls were added.
