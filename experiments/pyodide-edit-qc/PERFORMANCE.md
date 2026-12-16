> The later functional integration adds Python-owned filtering/selection and transactional local QC. These earlier measurements do not characterize QC execution; no new benchmarks were run.

> Historical report: these measurements precede the 5,000-row loading and shared-UI update. No new benchmarks or performance measurements were run for that update.

# Edit & QC (Local) — Stage 1 integration validation

Measured on 10 December 2026 with Chrome/159.0.8154.58, Next.js 16.2.1
in development mode, Pyodide 0.29.3 and the reproducible loopback SensorThings
mock. These are measured mock-data results from one integration run. Real
annual-source validation remains **pending**; the results are not predictions
for a production deployment. CDN/browser cache state was not controlled.

## Application integration verified

The browser test starts at the existing `/qc` selection step, confirms the
neighboring experimental Local navigation entry exists, selects the same
configured source and Datastream, and invokes the contextual Local button.
Source `source-1`, Datastream `1`, the full 2025 UTC interval, and display offset
**UTC+05:30** arrive unchanged at `/qc/local`. No credentials enter that URL.
The test loads and disposes a 61-observation dataset through the integrated
controls before loading the annual dataset. It uses a synthetic editor token
accepted only by the local fixture; no real credentials or QC execution are used.

The old experimental page redirects to the application route. The dedicated
Worker and reusable Python workspace are reused; no additional benchmark UI,
engine selector, persistence, editing or automatic QC execution was added.

| Measurement | Observed |
| --- | ---: |
| Small dataset count | 61 |
| Small load including first runtime startup | 11.879 s |
| Annual observations ingested | 525,600 |
| Annual pages, at 1440 rows/page | 365 |
| Annual retrieval, summed fetch and page-body reads | 6.417 s |
| Annual workspace construction, including page conversion/finalize/bridge | 8.153 s |
| Annual complete load, including fresh Worker/runtime startup | 24.568 s |
| Annual time to first visualization, animation-frame marker | 24.676 s |
| Overview M4 plus independent quality aggregation | 56.8 ms |
| Overview numerical points | 3,079 |
| ECharts wheel zoom Worker round trip | 99.0 ms |
| Exact 61-observation one-hour query round trip | 8.9 ms |
| Next 100-row table page, Python execution | 4.3 ms |
| Next table page round trip | 5.0 ms |
| Accounted workspace buffers | 74,312,858 bytes (70.9 MiB) |
| WASM allocated capacity, loaded | 410,845,184 bytes (391.8 MiB) |
| Accounted workspace bytes after release | 0 |
| WASM capacity after Python release, before termination | 410,845,184 bytes |
| Main renderer used JS heap, forced GC before close | 29,236,160 bytes |
| Main renderer used JS heap, forced GC after close | 28,159,248 bytes |
| Maximum 50 ms main-thread timer lateness during annual run/interaction/release | 94.7 ms |

The timer maximum is reset after the small dataset closes; it excludes initial
application startup and the small dataset's first rendering. Wheel zoom has an
additional 120 ms debounce, plus rendering, beyond the listed Worker round trip.
The first visualization marker is an animation-frame callback after ECharts
receives data, not a GPU presentation timestamp. Complete load includes package
startup and time between bounded pages, so it exceeds retrieval plus construction.

The annual overview retained extrema 1.85011 and 56.62694, explicit missing
separators, and independent counts for all 175,200 non-null quality values.
Categories `0` and `4` are separate chart series; rare flags do not depend on
numeric extrema selection. Exact ID `9007199254740993` survived without JS
rounding. The wheel zoom covered 477,817 observations; the exact one-hour query
returned all 61 observations. Table paging returned only 100 exact rows.

Cancellation passed after a subsequent load began ingesting pages. The Worker
was terminated and the workspace stayed closed without late results. Both small
and annual sessions released successfully. Python release reported zero live
workspace buffer bytes; WASM capacity stays allocated until Worker termination.

Workspace accounting excludes Python objects/runtime overhead. CDP heap values
cover the **main renderer**, excluding Worker Python/WASM memory. Browser process
RSS, total cross-context memory, and physical reclamation after termination
were **not measured**; no estimates are substituted. The roughly 392 MiB WASM
capacity includes the validated scientific runtime, not just observations.

## Focused proof and limits

* Five Python correctness tests pass: exact integer/decimal/overflow tokens,
  timestamp semantics, missing/invalid values, extrema, quality, unordered and
  duplicate times, exact paging, validation and release.
* Five API tests pass: raw page forwarding, source/cookie authentication,
  configured-origin pagination, collection restrictions, encoded string keys,
  invalid requests, authentication failure and page bounds.
* Two entry tests pass: exact context URL round trip and invalid parameter
  handling, including offset/interval validation and absence of credentials.
* All **121 existing production QC tests pass**. Production QC data loading,
  editor operations, service endpoints and Docker code were not changed. Only
  an additive Local entry was added before loading observations. A live Docker
  QC deployment was not exercised by this browser run.
* Focused lint passes for local code, the additive editor entry and API. Linting
  the existing Navbar also reports its pre-existing `setMounted` effect rule
  violation; that unrelated logic was left unchanged.
* Full TypeScript checking still reports 21 pre-existing errors in aggregation
  and form files; none are in the local integration.
* Browser assertions pass for contextual entry, small/annual loads, actual
  ECharts wheel zoom, exact zoom, exact table paging, cancellation and release.
  The final chart/control screenshot was inspected for readability.

The browser run used a temporary copy of the application, original layout and
installed dependencies, avoiding the repository's existing unwritable `.next`
lockfile. No saved source configuration was changed. Browser validation was
Chrome-only and development-mode. Production builds, real-source authorization,
remote throughput, changing upstream data, total process memory and Firefox
remain unvalidated. Live pagination has no cross-page snapshot guarantee when
upstream observations change during the load.

Raw evidence: [results/browser-local-mock.json](results/browser-local-mock.json).
The earlier [results/browser-mock.json](results/browser-mock.json) records the
initial isolated loading pilot and is historical evidence, not this entry test.
Reproduction and architecture: [README.md](README.md).

Review this Stage 1 data-management integration before proceeding to manual
editing or automatic QC execution.
