# Check-specific Local QC execution — 11 December 2026

Range/Missing no longer construct historical buffers. Verified temporal paths
use their own stored window. `local_checks.py` executes entirely inside the
existing Pyodide Worker; `local_qc.py` retains transactional flags and provenance.
No GUI, original editor, Docker service or validated historical engine was changed.

## Strategies and integrated latency

One GUI-triggered **Run all over 2,000 observations** per check before/after, using
the existing SensorThings fixture and actual editor/Worker/workspace. Both versions
include 62 preceding one-minute observations. Runtime loading is excluded. Each
check runs separately, in two workspaces holding at most four configured checks.
Times are Worker command completion, including staging, classification and commit;
these single-run diagnostics are not statistical benchmarks or real-data timings.

| Stored check | Execution strategy | Before | After |
|---|---|---:|---:|
| Range, -20..40 | One native SaQC call on the complete relevant series | 861.6 ms | 99.5 ms |
| Missing (`flagNAN`) | One native SaQC call on the complete relevant series | 812.3 ms | 168.4 ms |
| Constants, 60min, thresh=0, min_periods=40 | Vectorized rolling max−min endpoint predicate | 1,187.2 ms | 182.0 ms |
| Variance, 60min, thresh=.01, regular series | Native SaQC `getApply`/`varQC` rolling endpoint statistic | 18,534.7 ms | 448.4 ms |
| Standard Z-score, 60min, thresh=3, min_periods=40, center=false | Historical guarded buffered fallback | 1,265.4 ms | 1,276.7 ms |
| Modified Z-score, same window/threshold/coverage | Historical guarded buffered fallback | 1,279.2 ms | 1,264.3 ms |
| Jumps, 60min, thresh=3, min_periods=40 | Historical guarded buffered fallback | 1,126.3 ms | 1,119.7 ms |

[Raw measurements and exact result digests](results/check-specific-2000.json)
match for every check: complete quality tokens, pending/stale check bits, outcome
states and reasons. The previous integrated adapter is the baseline. Libraries,
Pyodide packages, GUI and fixture are identical. Temporary timing/digest hooks
were confined to an isolated application copy and removed afterward.

## Why the temporal strategies differ

- **Range/Missing:** native SaQC runs once per selected check over the complete
  relevant numeric series: all primary observations, selected observations, or
  pending targets for Run affected. It reads no historical values. Only a compact
  boolean verdict array is cached in Python. Mask publication remains bounded,
  with existing cancellation checkpoints. Missing results retain the historical
  **No data / state 00** verdict and pending status; this refactor does not change
  them into failed observations merely because native `flagNAN` marks NaNs BAD.
- **Constants:** full-series `flagConstants` propagates flags backwards from
  later constant windows, which differs from checking every observation as the
  newest buffer value. Its verified endpoint verdict is exactly SaQC's trailing
  rolling maximum minus minimum comparison. The historical full-window and
  coverage eligibility checks are retained. No future observation is consulted.
- **Variance:** full-series `flagByVariance` also propagates flags backwards.
  The optimized endpoint calls its existing `getApply` and `varQC` helpers with
  the configured window, inferred regular interval and unchanged maxna/maxna_group
  parameters. An irregular or too-short frequency context uses the historical
  fallback, preserving per-buffer frequency inference and unsuccessful verdicts.
- **Z-score:** native whole-series calls are not unconditionally equivalent.
  Standard rolling standard-deviation roundoff can flip an exact cutoff verdict;
  a pinned regression reproduces this difference. Modified Z-score has nested
  rolling residual/median startup dependence on the historical buffer. Windowless
  Z-score uses the historical buffer population, not a whole-year distribution.
  These configurations retain the historical path instead of adding an epsilon
  rule or silently changing the statistical population.
- **Jumps:** SaQC compares adjacent windows and assigns change-point flags. A
  whole-series call can use later observations unavailable at a historical endpoint.
  Its buffer-sensitive placement remains on the existing safe fallback.

The runtime sampling/individual-buffer equivalence checks are absent from the
verified paths. They remain only inside the unchanged historical fallback.
Constants/Variance validate native parameters once per job; that probe is parameter
validation, not a repeated scientific-equivalence experiment.

## Context, selection and safety

Verified temporal statistics read only their own configured trailing window,
including data outside the editing/selection interval where available. Only target
observations receive updated flags. The historical n-row cap remains an eligibility
compatibility rule, including dense irregular data: additional context cannot turn
an historically insufficient-history verdict into a pass. Buffered fallback checks
still pass their individual stored window to SaQC and retain the legacy row-buffer
length (derived from the stored configuration) where changing it could alter results.
Unrecognized/invalid check definitions remain safely rejected by existing validation.

Original values/IDs/timestamps are immutable. Only Python-owned compact caches
and staged flags are added. Unrelated bits and pending checks are preserved. The
existing revision, failure/cancellation, atomic commit and mandatory commit-message
registry are unchanged. `engine.preview` with **no scientific slots** supplies the
existing mask-repair semantics for verified paths; it does not call SaQC or build
historical numerical buffers. Historical rows are built only for fallback checks.

## Regression proof

`test_check_execution.py` compares exact masks and outcome reasons with the original
historical implementation for missing/sentinel results, range endpoints, regular,
irregular and dense timestamps, different windows/min_periods, sparse selections,
private history, variance NaN allowances and Z-score cutoff sensitivity. It also
asserts one pointwise native call across multiple flag-update cores, no historical
sample checks on verified temporal paths, immutable originals, cancellation and
provenance. The existing check, correction, revalidation and provenance suites
remain part of the focused gate. No reference Datastream, persistence or UI feature
was added.

Validation: **50 Python scientific/transaction regression tests** and **190 Local/
original-editor JavaScript tests** passed. Additional focused cases cover all-missing
pointwise inputs and nullable SaQC defaults. Original-editor and Docker/historical
engine hashes match the pre-refactor snapshot. Temporary measurement processes and
instrumentation were removed; real Datastream timings remain a manual validation.
