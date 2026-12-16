# Pyodide / headless SaQC experiment

**Compatibility and scientific equivalence passed in real Chrome.** All six
service-supported QC functions work with a packaging-only fastdtw fallback and
a small GUI-import patch. All benchmark result fingerprints match original
native SaQC at 20,000, 52,560 and 525,600 rows. A maintainable browser engine is
technically feasible for this scope; annual variance remains slow. The desktop continuation below now validates full
annual historical evaluation for the two tested Z-score windows and identifies
a small unresolved RSS increase across repeated release cycles.

This experiment keeps all production QC code and the Docker service unchanged.
The original import failure is preserved in
[results/browser-unchanged.json](results/browser-unchanged.json). The continuation
packages the **genuine fastdtw fallback** and defers SaQC desktop imports. No
scientific QC algorithm is patched, omitted or replaced with a dummy.

## Run the experiment

The checked-in wheels, exact service-source snapshots and native reference are
served as static assets. Run the existing frontend normally, then open
`/experiments/pyodide-qc` under its configured base path. The current development
setup uses **`http://localhost:3000/gui/experiments/pyodide-qc`**. Initialize and
verify equivalence before choosing a dataset and an individual operation or all
benchmarks. The interface shows versions, progress, operation times, native
reference times, memory labels, QC summaries and at most 4,000 MinMax points.
Cancel terminates the worker and discards all Python state; initialize again to
restart. There is no production data access, edit persistence, undo or audit log.

Runtime packages download from pinned Pyodide 0.29.3 on jsDelivr and PyPI.
Experimental wheels are local, hash-checked static assets, with complete
micropip dependency resolution enabled. Native arrays never cross to JavaScript;
only statistics, fingerprints and downsampled points do. Corrections and
interpolation are non-destructive calculations on the retained Python dataset.
No new application backend is involved.

### Quick Chrome / Firefox check

Open **`http://localhost:3000/gui/experiments/pyodide-qc/smoke.html`** in
each browser, or use **Quick Chrome / Firefox test** on the experimental page.
Click **Avvia prova rapida** and expect **SUPERATO**. Download the JSON result
to capture the actual browser, versions, timings and diagnostics. The same
page works under the deployment's configured base path. Use HTTPS or localhost
(wheel integrity checks require Web Crypto), and allow access to jsDelivr/PyPI.

This uses the existing worker and packages with just 512 deterministic rows:
all six supported functions (seven configurations, including both Z-score
methods), missing values and numerical fingerprints, plus `historical.py` with
a 30-minute Z-score window and an irregular timestamp gap. Results must match
the existing original-native-Python reference. Data remains in Python. Errors
produce **NON SUPERATO**; interruption discards the worker. A successful smoke
test does **not** unlock the full scientific/desktop benchmark gate.

Both real headless browsers passed on 3 December 2026:

| Browser | Total including runtime/packages | Small QC test | Artifact |
| --- | ---: | ---: | --- |
| Chrome 158.0.8127.107 | 16.16 s | 1.05 s | [smoke-chrome.json](results/smoke-chrome.json) |
| Firefox 154.0 | 15.94 s | 1.44 s | [smoke-firefox.json](results/smoke-firefox.json) |

These are compatibility checks on this Linux desktop, not cold-cache speed
comparisons, mobile validation or a repeat of annual stress tests. Existing
annual and lifecycle evidence remains Chrome-only. First downloads on another
device can take longer. The native smoke check also rejects a deliberately
altered expected flag fingerprint.

For automated reproduction, serve `ui/public` on localhost:8765 as described
below. Start Chrome with an isolated temporary profile and CDP port 9227;
start Firefox with an existing temporary profile directory and BiDi port 9228:

```sh
google-chrome --headless --disable-gpu --no-first-run \
  --user-data-dir=/tmp/pyodide-qc-smoke-chrome --remote-debugging-port=9227 about:blank
mkdir -p /tmp/pyodide-qc-smoke-firefox
firefox --headless --no-remote --profile /tmp/pyodide-qc-smoke-firefox \
  --remote-debugging-port=9228 about:blank
```

Run the browsers in separate terminals, then use Node 22+ (no npm dependency):

```sh
node experiments/pyodide-qc/smoke-probe.cjs chrome /tmp/smoke-chrome.json
node experiments/pyodide-qc/smoke-probe.cjs firefox /tmp/smoke-firefox.json
```

The runner asserts native equivalence and that full benchmarks were neither
run nor unlocked. For the recorded Firefox run, the Snap launcher could not
start in this execution environment; the already-installed Firefox binary at
`/snap/firefox/current/usr/lib/firefox/firefox` ran directly with an isolated
temporary profile. No browser settings, production dependencies or QC services
were changed.

### Rebuild the isolated wheels

```sh
python3 experiments/pyodide-qc/build_wheels.py /tmp/pyodide-qc-sources
```

The standard-library builder downloads hash-pinned upstream archives, packages
the pure Python fallback, patches one SaQC source file, regenerates wheel
RECORD hashes and copies `historical.py`, `engine.py` and `test_engine.py`
**byte-for-byte** from the current service. It asserts no other SaQC Python
source differs. Wheel ZIP timestamps are fixed; repeated builds produced
identical SHA-256 hashes. The manifest records wheel/source hashes and includes
hashes of the benchmark/service files, including desktop.py. If native result files exist,
they are copied into public assets too. Rebuild and regenerate native references
when changing those service sources.

### Regenerate the original native reference

Run from the repository root, using the existing QC image (no image rebuild or
changes to running containers). Mount the repository read-only:

```sh
docker run --rm --network none -e MPLBACKEND=Agg -e PYTHONDONTWRITEBYTECODE=1 \
  -v "$PWD:/workspace:ro" --entrypoint python istsos4-gui-saqc \
  /workspace/experiments/pyodide-qc/native_benchmark.py --equivalence-only \
  > experiments/pyodide-qc/results/native-equivalence.json

docker run --rm --network none -e MPLBACKEND=Agg -e PYTHONDONTWRITEBYTECODE=1 \
  -v "$PWD:/workspace:ro" --entrypoint python istsos4-gui-saqc \
  /workspace/experiments/pyodide-qc/native_benchmark.py \
  > experiments/pyodide-qc/results/native-benchmark.json

python3 experiments/pyodide-qc/build_wheels.py /tmp/pyodide-qc-sources
```

The native runner imports **original installed SaQC 2.7.0.post3**, with service
modules loaded from `qc-service`. It does not install experimental wheels in
that environment. Read-only disposable containers leave the production service
untouched. Full native execution includes the equivalence fixture again.

### Reproduce the real Chrome worker test

Serve the existing static assets for testing, separately from application
hosting. Node 22+ and Chrome are required; no npm test dependency is needed.

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory ui/public
# In another terminal:
google-chrome --headless --disable-gpu --no-first-run \
  --user-data-dir=/tmp/pyodide-qc-cdp --remote-debugging-port=9227 about:blank
# In another terminal:
node experiments/pyodide-qc/browser-probe.cjs \
  experiments/pyodide-qc/results/browser.json --benchmarks
python3 experiments/pyodide-qc/compare_results.py
```

Omit `--benchmarks` for the compatibility/equivalence gate alone. The standalone
[probe.html](../../ui/public/experiments/pyodide-qc/probe.html) runs exactly the
same worker as the Next.js page. The runner disables local HTTP caching, waits
for completion (up to 30 minutes), records events and browser version, and
asserts import, equivalence and benchmark completion. `--benchmarks` also tests
termination during real historical work. Stop the test browser/static server
afterward. The static server is test tooling, not a new deployed backend.

## Dependency analysis and compatibility matrix

The exact upstream SaQC wheel is **2.7.0.post3**, SHA-256
`9dda31736343bd859539df64ebe630601453f7fa309b7ea8ccc8661a8db5fb21`.
The import path is `saqc.__init__ -> saqc.core -> core.core -> saqc.funcs`.
`saqc.funcs.__init__` eagerly imports every mixin into `FunctionsMixin`, including
`PatternMixin` and `ToolsMixin`. As a result, even `flagRange` requires imports
that only DTW patterns or desktop interfaces actually use.

An AST scan of every Python file in the exact upstream wheel found all of the
following imports, with no others of fastdtw or tkinter:

| Upstream source | Import | Actual consumers |
| --- | --- | --- |
| `saqc/funcs/pattern.py:10` | `import fastdtw` | `_getEdgeIdx` (called by plateau edge detection / `flagPlateau`), `calculateDistanceByDTW` (called by `flagPatternByDTW`) |
| `saqc/funcs/tools.py:11` | `import tkinter as tk` | `flagByClick`, GUI mode creates `tk.Tk()` |
| `saqc/lib/selectionGUI.py:9` | `import tkinter as tk` | `MplScroller(tk.Frame)` and its controls; this module also defines `SelectionOverlay` |

`tools.py:23` imports both GUI classes at module scope. Deferring just the
`tkinter` import in tools would therefore be insufficient: class definition in
`selectionGUI.py` still requires Tk. Its `backend_tkagg` import is already
inside a GUI method. Both eager dependencies are unrelated to the service's
supported scientific checks.

| Dependency / functionality | Browser outcome / treatment | Scope and remaining limits |
| --- | --- | --- |
| SaQC 2.7.0.post3 | `2.7.0.post3+pyodide1`, one source file patched | Six service functions; seven configurations tested |
| fastdtw 0.3.4 | `0.3.4+python1`, unchanged upstream Python fallback | Real algorithm; a DTW distance/path fixture is compared, not the entire pattern API |
| Tkinter | Not installed; imported lazily for `flagByClick` only | Desktop selection explicitly unsupported with Agg |
| NumPy, pandas, SciPy | Pyodide distribution packages | pandas remains service-pinned 2.3.3; Python/other package versions differ from native |
| Matplotlib | Distribution package, `Agg` selected before SaQC import | Static rendering remains available; interactive `plot()` and `flagByClick` fail explicitly |
| scikit-learn, pyarrow, pydantic / pydantic-core | Distribution packages load successfully | Full APIs and multiprocessing/parallel workloads are not certified |
| Click, docstring_parser, fancy-collections, outlier-utils, typing_extensions | Pure Python packages resolve and import | Installed versions recorded in artifacts |
| FastAPI, Uvicorn | Not installed in worker | HTTP server dependencies are unnecessary client-side |
| `multiprocessing.Pool`, `cpu_count` in pattern helpers | No worker process support assumed | Large `flagPlateau` paths need separate work before claiming support |
| SciPy `signal.ricker` / `signal.cwt` in plateau helpers | Version-sensitive, removed from newer SciPy | Full plateau API outside this experiment; no compatibility shim added |
| Optional `momentfm` extra | Not requested or installed | Foundation-model functionality outside the service's scope |

### All functions allowed by the QC service

`qc-service/engine.py:ALLOWED` and `ui/features/qc/lib/checks.ts` support the
same six names. None calls fastdtw or desktop GUI code.

| Function | Implementation / parameters exercised | Result contract |
| --- | --- | --- |
| `flagRange` | outliers mixin; min -10, max 40 | BAD flags, unchanged values |
| `flagNAN` | breaks mixin | Explicit missing-value flagging |
| `flagConstants` | constants mixin; 30min, threshold 0, min_periods 20 | Rolling constant regions |
| `flagZScore` | outliers mixin; standard **and** modified, 30min, threshold 3.5, center=False, min_periods 20 | Trailing windows as required by service validation |
| `flagJumps` | breaks/changepoints; 5min, threshold 6, min_periods 1 | Adjacent-window jump detection |
| `flagByVariance` | constants/variance helpers; 30min, threshold .005, maxna 5, maxna_group 2 | Regular sampling required; irregular historical buffers may be unevaluable |

The original service still owns normalization of missing sentinels, coverage and
history eligibility, and istSOS two-bit masks. The browser executes copies of
those exact modules rather than recreating the mask rules in JavaScript.

## Exact compatibility changes

1. **fastdtw packaging only.** Source archive version 0.3.4, SHA-256
   `2350fa6ec36bcad186eaf81f46eff35181baf04e324f522de8aeb43d0243f64f`.
   Copy upstream `fastdtw/__init__.py` and `fastdtw/fastdtw.py` unchanged into a
   `py3-none-any` wheel; omit the optional Cython/C++ extension. Upstream's
   existing ImportError fallback selects its real Python implementation.
   NumPy remains a declared dependency. The sdist omits its LICENSE file, so
   the MIT license is included from upstream tag v0.3.4, revision
   `ea13ae2e6761f056623ff1d3ac6c71fcf4f94497`, preserving the copyright notice.
   [License copy](licenses/fastdtw-MIT.txt).
2. **SaQC GUI imports only.** Remove module-level Tkinter and selectionGUI
   imports from `saqc/funcs/tools.py`; import them inside `flagByClick`.
   Raise a clear RuntimeError for missing Tkinter or non-interactive Agg.
   `plot` raises when it would call interactive `show` under Agg; an explicit
   save path or supplied axes can still use static rendering. The complete
   source diff is [saqc-tools.patch](saqc-tools.patch).
3. **Runtime configuration.** Select Agg before SaQC imports. This is worker
   setup, not an algorithm patch. No dummy Tk modules or monkey-patched QC
   methods are installed.
4. **Artifact metadata.** Use PEP 440 local versions `+python1` and `+pyodide1`
   to distinguish the experiment. Update dist-info, WHEEL and RECORD metadata.
   All original SaQC license files and all Python source other than tools.py
   are retained byte-for-byte, including historical algorithms and DTW calls.

The first requested fastdtw approach works, so no optional-dependency/lazy-DTW
patch is necessary. A future upstream alternative is a `dtw` extra plus local
imports in `_getEdgeIdx` and `calculateDistanceByDTW` with explicit missing-extra
errors; that would be a larger public packaging change. The small GUI-import
patch and publishing a pure-Python fastdtw wheel are preferable upstream steps
to maintaining a fork of scientific code.

## Scientific equivalence method

A shared [benchmark.py](../../ui/public/experiments/pyodide-qc/benchmark.py)
runs on native original SaQC and the browser experimental package. Seed
**20261127** generates one-minute series with daily and annual seasonality,
noise, spikes, missing intervals, 80-minute constant periods, offsets and drift.
Base inputs are rounded to six decimals to avoid libm last-bit differences.
There are no user observations or observation arrays in React state.

The gate checks a 512-row fixture:

- All six supported functions (both Z-score methods), complete flag arrays,
  NaN positions, and returned numerical values.
- Every target as the newest observation in its historical buffer, including
  a two-hour timestamp gap, initial partial history, anomalies and missing
  periods at 64-target batch boundaries. All 512 targets are also evaluated
  individually; `bad` **and** `ran` arrays must match batched evaluation.
- Explicit invalid-check buffers must remain `ran=False`, never a passing QC
  result. Irregular variance buffers preserve the original failure behavior.
- Full service preview outputs for seven single-check configurations, missing
  sentinels, coverage and quality masks; all **33 existing service tests**.
- Bulk arithmetic, linear interpolation, and one genuine fastdtw distance/path
  fixture. A DTW fixture is supporting evidence, not certification of every
  DTW operation or tie-breaking behavior.

Flags and boolean arrays use exact whole-array fingerprints. Floating-point
numerical arrays are quantized at **1e-8** before hashing, with NaN, +inf and
-inf masks hashed separately. Equal quantized results bound finite differences
below 1e-8; they are not a claim of bitwise floating-point identity. Native and
browser package versions are reported separately. Only the expected
`engineVersion` metadata field is excluded from service-output comparison;
scientific outputs and warnings remain compared. This exclusion does not hide
QC result differences.

## Benchmark scope and interpretation

At each of 20,000, 52,560 and 525,600 observations, the worker measures creation,
all seven check configurations, bulk numerical calculation, linear interpolation,
MinMax to at most 4,000 points, representative 30-minute and six-hour historical
buffers, and five repeated standard Z-score calls. The source DataFrame remains
inside Python. Native runs use identical generator, configurations and functions.
Full-data benchmark result fingerprints are compared separately from the gate.

The initial sample benchmarks (superseded for annual coverage by the desktop
continuation below) use batches of at most 128 targets with **global
indices into the full retained time/value arrays**. They evaluate 256 targets
from the deterministic candidate set (including initial history and distributed
positions), not every observation in the annual series. Each call retains the
preceding context (33 or 363 observations); no independent chunk slicing loses
history. These measurements do not establish throughput for all 525,600 newest-
buffer evaluations or for a full service preview with hundreds of thousands of
JSON observation rows.

Timings include compact result/fingerprint creation and browser JSON conversion,
with a yield between operations. They are single-machine, single-run wall
measurements, including cache/JIT effects, not controlled cross-platform
performance ratios. The browser fixture itself is synchronous Python and can
block worker message handling for about a minute. UI/main-thread responsiveness
and worker responsiveness are different measurements.

Memory fields have deliberately different meanings:

- `wasmAllocatedBytes`: actual WASM linear-memory **capacity**, including
  runtime/packages and unused high-water capacity. It is not live Python heap,
  browser RSS, or a leak measurement. Linear memory generally does not shrink.
- `dataframeAccountedBytes`: pandas `memory_usage(index=True, deep=True)` for
  the retained DataFrame, including index caches when present. It excludes
  most interpreter/runtime and temporary allocations.
- `theoreticalIndexAndValueBytes`: exactly `rows * 16` for one float64 value
  and one int64 timestamp. It is a storage calculation, **not measured heap**.
- `nativePeakRssBytes`: Linux process peak RSS from `getrusage`, cumulative
  over the native run. It is not directly comparable to WASM capacity.
- Browser/JavaScript heap and whole-browser RSS were **not measured in the
  initial run**. The desktop continuation below adds page V8 and process RSS.

Worker timer delays are measured by scheduling a real timer before each call;
main-thread heartbeat and ping round-trip delays are recorded independently.
Python calls are synchronous between yields. Cancellation uses
`Worker.terminate()` from the responsive parent rather than a cancel message
that would wait behind Python. The termination-call latency is measured; actual
physical memory reclamation latency is not. Cancellation discards the dataset.

## Measured results — 3 December 2026

[Raw Chrome events](results/browser.json),
[original native equivalence fixture](results/native-equivalence.json),
[native timings](results/native-benchmark.json), and
[full comparison](results/comparison.json) are checked in. The comparison tool
asserts equality of all 60 matched benchmark outputs (20 per dataset), including
input, flag, numeric, missing-value, historical bad/ran and downsample-index
fingerprints. No supported-function dependency blockers remain in these tests.

Chrome 158.0.8127.107 on Linux initialized Pyodide in **0.793 s** and completed
scientific dependency loading/headless SaQC import by **9.736 s** cumulative.
The full equivalence fixture took **68.755 s**, with all 33 service tests passing.
These are cache-sensitive single-run measurements, not cold-start guarantees.

Times below are **native / browser seconds**, rounded to three decimals;
`<0.001` denotes a nonzero measurement below one millisecond.

| Operation | 20,000 | 52,560 | 525,600 |
| --- | ---: | ---: | ---: |
| DataFrame creation | 0.077 / 0.115 | 0.158 / 0.132 | 0.128 / 0.170 |
| Range | 0.004 / 0.008 | 0.006 / 0.011 | 0.031 / 0.068 |
| Missing values | 0.003 / 0.008 | 0.005 / 0.011 | 0.031 / 0.064 |
| Constants | 0.007 / 0.012 | 0.010 / 0.019 | 0.064 / 0.130 |
| Z-score standard | 0.006 / 0.012 | 0.009 / 0.016 | 0.051 / 0.088 |
| Z-score modified | 0.015 / 0.021 | 0.033 / 0.041 | 0.283 / 0.336 |
| Jumps | 0.079 / 0.184 | 0.221 / 0.455 | 1.996 / 4.432 |
| Variance | 2.345 / 3.984 | 6.267 / 10.417 | 63.201 / 98.131 |
| Bulk arithmetic | <0.001 / 0.010 | <0.001 / 0.012 | 0.004 / 0.022 |
| Linear interpolation | <0.001 / 0.003 | 0.001 / 0.004 | 0.009 / 0.030 |
| MinMax downsample | 0.029 / 0.066 | 0.030 / 0.070 | 0.031 / 0.066 |

Historical times below are the sum of two 128-target batches per window,
using the full dataset as context:

| Historical window | 20,000 | 52,560 | 525,600 |
| --- | ---: | ---: | ---: |
| 30min | 0.918 / 1.289 | 0.917 / 1.378 | 0.941 / 1.290 |
| 6h | 1.679 / 2.439 | 1.652 / 2.465 | 1.677 / 2.330 |

| Observations | Initial DataFrame accounting | Maximum DataFrame accounting | Maximum WASM capacity | Native process peak RSS |
| --- | ---: | ---: | ---: | ---: |
| 20,000 | 320,000 bytes | 717,340 bytes | 272.2 MiB | 243.7 MiB |
| 52,560 | 840,960 bytes | 2,430,236 bytes | 272.2 MiB | 247.4 MiB |
| 525,600 | 8,409,600 bytes | 21,123,612 bytes | 326.6 MiB | 325.9 MiB |

The theoretical annual index/value storage is 8,409,600 bytes (8.02 MiB),
considerably smaller than runtime capacity. Index lookup caches increase pandas
accounting during checks. WASM capacity stays at **272.2 MiB** during both
smaller workloads and rises to **326.6 MiB** for the annual workload. Five repeated
standard Z-score runs show identical flags, stable DataFrame accounting and
unchanged WASM capacity at each size; annual repeats take 0.083–0.084 s each.
This short repeat test detects no capacity growth; it cannot establish leak-free
behavior over long sessions.

The parent heartbeat's maximum extra delay was **0.30 ms** in this headless run.
Worker ping round trips reached **98.013 s**, and the per-operation worker timer
was delayed **98.081 s** during annual variance. A worker protects React's main
thread, but does not make a synchronous scientific call responsive to messages.
Historical batching limits each measured sample call to roughly 0.64–1.25 s;
this is a bound observed for these parameters, not a universal bound.

Cancellation was triggered 100 ms after starting another annual historical
run. A progress event confirms work had begun. The parent termination call
returned in **0.10 ms** and no result/completion arrived during the remaining
observation interval (about 650 ms). Physical memory reclamation and a resumed
worker retaining state are not claimed.

### Recorded runtime versions

| Package | Original native image | Browser experiment |
| --- | --- | --- |
| saqc | 2.7.0.post3 | 2.7.0.post3+pyodide1 |
| fastdtw | 0.3.4 | 0.3.4+python1 |
| numpy | 2.5.4 | 2.2.5 |
| pandas | 2.3.3 | 2.3.3 |
| scipy | 1.18.1 | 1.14.1 |
| matplotlib | 3.11.2 | 3.8.4 |
| scikit-learn | 1.9.1 | 1.7.0 |
| pyarrow | 26.0.1 | 22.0.0 |
| pydantic | 2.14.2 | 2.12.5 |

Native uses CPython 3.12.16; Pyodide uses CPython 3.13.2. Transitive versions
come from the existing image and Pyodide distribution respectively, with other
pure-Python packages resolved through micropip. Versions are recorded, not
assumed equal. Tested equivalence across these versions is strong evidence for
the fixtures, not a proof over all parameter combinations or future releases.

## Recommendation and remaining work

**Continue the WebAssembly approach.** A small, reviewable GUI-import change and
an upstream pure-Python wheel solve the import blockers without changing
scientific algorithms. The exact supported QC set, existing historical code and
service tests work in a dedicated browser worker, including a full year held in
Python memory. This is a credible upstream-compatible implementation path,
not a reason to maintain a divergent scientific fork.

Do not retire the service based on this experiment alone. Annual variance is
slow in both environments and blocks worker messages; immediate cancellation
currently requires losing the runtime and dataset. The desktop continuation now checks newest-buffer historical QC over every
annual observation for the 30min and 6h Z-score configurations. Other historical
checks/windows, target mobile/low-memory devices, real observation ingestion and
very long sessions remain outside this validation. Broad SaQC
pattern, GUI, multiprocessing and optional-model APIs are outside the certified
scope. Align and lock deployment dependencies and broaden scientific fixtures
before a production migration. Keep the existing service available during that
validation; this experiment changes none of it.

The optional 1,000,000-row size is available in the interface but was not run.
No undo/redo, persistence or detailed audit history was added.

## Verification

- Real Chrome import, SaQC initialization, seven configurations, historical and
  full service-mask comparison, all 33 existing service tests: pass.
- Native versus browser outputs at all three required sizes, repeated checks
  and downsample indices: pass (`compare_results.py`).
- Genuine DTW distance/path fixture and explicit interactive plotting errors:
  pass. GUI methods are not represented as working scientific substitutes.
- Hash-pinned source build, unchanged scientific source assertion, deterministic
  wheel hashes and wheel RECORD integrity: pass.
- Focused ESLint, standalone TypeScript and JavaScript/Python syntax checks: pass.
- The Next.js route renders at `/gui/experiments/pyodide-qc`, and its served worker
  matches the tested worker byte-for-byte.
- Repository-wide TypeScript still reports 21 errors in pre-existing untracked
  aggregation/form files. Those files were not changed.


## Desktop continuation: full annual batches and release cycles

The continuation is isolated in `desktop.py`, `native_desktop.py`,
`desktop-probe.cjs` and `compare_desktop.py`. Existing scientific functions,
`qc-service/historical.py`, the Docker service and production dependencies are
unchanged. Previous results remain intact; new results use separate
`native-desktop.json`, `browser-desktop.json` and `desktop-comparison.json`
artifacts under `results/`.

### Reproduce desktop validation

Generate the full native reference using the original installed SaQC in the
same read-only disposable image as before:

```sh
docker run --rm --network none -e MPLBACKEND=Agg -e PYTHONDONTWRITEBYTECODE=1 \
  -v "$PWD:/workspace:ro" --entrypoint python istsos4-gui-saqc \
  /workspace/experiments/pyodide-qc/native_desktop.py \
  > experiments/pyodide-qc/results/native-desktop.json
python3 experiments/pyodide-qc/build_wheels.py /tmp/pyodide-qc-sources
```

Start the static server and real Chrome with remote debugging as documented
above, then run:

```sh
node experiments/pyodide-qc/desktop-probe.cjs \
  experiments/pyodide-qc/results/browser-desktop.json
python3 experiments/pyodide-qc/compare_desktop.py
```

The runner reuses **one worker and one Pyodide runtime** for initialization,
annual variance, full annual history, two soft cancellations and all five
annual load/QC/release cycles. It checks every batch against native fingerprints
and saves partial progress while running. Allow substantially longer than the
initial sample benchmarks. Do not edit the worker/Python assets during a run.

The Next.js experiment also exposes **Annual variance in batches**, **Full annual
history: 30min and 6h**, **Five annual load / QC / release cycles**, and **Release
Python data (keep runtime)**. These desktop operations use 525,600 observations.
**Cancel at batch boundary** preserves the runtime and input, discards partial QC
outputs and permits retry. **Cancel / release worker** remains the immediate
hard stop, discarding the runtime too. Measured Chrome heap/RSS requires the
external test runner; the page itself cannot read browser process memory.

### Variance mechanism and invariant

Native cProfile on 20,000 rows identifies `statPass -> getApply -> rolling.apply`
and `varQC` as the dominant path. `varQC` alone accounts for about 4.78 of the
5.49 profiled seconds, with roughly 19,447 callback evaluations. Profiling adds
overhead; those numbers are diagnostic, not comparable to unprofiled wall times.
No vectorized replacement, lower-precision arithmetic or different variance
formula is used.

`statPass` marks the entire interval of a violating rolling window, propagating
its endpoint decision backward. A core therefore needs **past and future**
context. Each 8,192-row variance core is evaluated with 30 one-minute samples on
both sides (clipped at the real series ends), using the original SaQC call.
Only the core flags are retained. The whole source value array must remain
unchanged, including NaNs. Nine additional cases compare windows of 5min,
30min and 6h with core sizes 32, 127 and 512, including plateaus, near-threshold
variation, missing values and ends. The annual native batched array is compared
with a fresh monolithic original SaQC reference; Chrome checks all 65 cores and
the final complete array against that reference.

Batching is a responsiveness change. It does not remove per-window scientific
work and is not expected to make variance substantially faster.

### Full historical invariant

For each of 30min and 6h standard Z-score configurations, the native reference
calls the **unchanged `historical.newest_bad` once over all 525,600 targets**.
The browser runs that same function in 65 contiguous batches of at most 8,192
global targets. Each call retains the full timestamp/value arrays and its own
33- or 363-observation historical context. The final partial batch contains
1,312 observations. No context is reset at an outer batch boundary.

Both BAD and ran arrays are compared for every batch and for the whole year.
All 194 positions comprising the series endpoints and the positions immediately
before, at and after each of 64 outer boundaries are additionally recomputed as
individual buffers in both runtimes. This is full-year evaluation for these two
historical configurations, **not all possible checks/windows**, nor an annual
JSON service-preview request. Service eligibility/coverage masks remain tested
by the original fixtures; raw historical `ran` is not a coverage eligibility flag.

### Memory measurement protocol

Five cycles in the same warmed worker each generate the full annual dataset,
run range and standard Z-score checks, run the complete batched variance check,
then explicitly release the source DataFrame and all retained QC arrays.
Every result must match the native reference again; release cannot substitute
for a failed scientific comparison.

The worker pauses at 16 measurement checkpoints: an initial release, then
loaded/QC/released phases for five cycles. The test runner forces V8 GC in the
page, waits 250 ms, and measures while Python remains paused. Python GC is
explicit too. Worker V8 GC/heap RPCs do not respond in this Chrome environment;
worker live JavaScript heap is explicitly unavailable rather than estimated. This instrumentation is disclosed; it is not the normal
application's automatic memory behavior.

- **Measured V8 memory:** CDP `Runtime.getHeapUsage` for the page, with
  used/total/embedded/backing-storage fields as available. These are V8 metrics,
  not worker live heap, Python allocation counts or whole-browser RAM.
  `workerJsHeap` is null, with the availability limit recorded in every snapshot.
- **Measured RSS:** `/proc/<pid>/status` VmRSS for process IDs returned by this
  isolated Chrome's `SystemInfo.getProcessInfo`. Report renderer RSS separately
  and the sum over Chrome processes. The sum can count shared pages multiple
  times; it is not USS/PSS or exact physical browser consumption.
- **WASM capacity:** the actual linear-memory buffer byteLength. Freed Python
  arrays need not reduce this allocator high-water mark.
- **pandas accounting / retained arrays:** `memory_usage(deep=True)` and QC
  arrays' `nbytes`, plus the separate theoretical `rows * 16` storage calculation.
  Zero retained bytes on release proves those explicit references are gone,
  not that all runtime memory has returned to the operating system.

The test harness drains progress events into the external Node report and
retains only the last status in its DOM, avoiding an ever-growing browser log.
Measured Chrome RSS excludes the Node runner and the existing application
containers. These are engine/harness measurements, not measurements of the
full production React/ECharts UI. Five cycles can reveal growth; they cannot
prove leak-free behavior over arbitrarily long sessions.

The recorded run encountered a collector issue at the initial released pause:
this Chrome omitted the worker URL and did not answer child-target Runtime
requests. Scientific jobs and both cancellation tests had already passed. The
collector resumed that same paused worker using the available page V8 and
process RSS measurements, without regenerating the runtime or dataset. This is
recorded as `measurementRecovery` in the artifact. The guarded
`--resume-memory` option supports that initial checkpoint recovery; normal fresh
runs use the standard command above and do not request unavailable worker heap.

### Desktop results and limits — 3 December 2026

[Original native reference](results/native-desktop.json),
[complete Chrome events and snapshots](results/browser-desktop.json), and
[independent desktop comparison](results/desktop-comparison.json) are preserved
alongside the previous results. The native reference uses original installed
SaQC 2.7.0.post3; the browser uses the same experimental wheel as before.

**Scientific equivalence passed.** The offline comparison independently checks
65 contiguous cores per completed job, complete arrays, all boundary results,
two post-cancellation QC calls and all five load/QC/release cycles. There is one
runtime initialization throughout the session. Recovered measurement collection
did not restart that runtime. No production service, dependency or Edit & QC
source was changed.

| Annual operation | Native reference | Chrome batched wall time | Largest Chrome batch | Whole-array result |
| --- | ---: | ---: | ---: | --- |
| Variance, 30min | 60.525 s | 106.276 s | 1.625 s | 1,601 BAD flags; values/NaNs unchanged |
| Historical Z-score, 30min | 2.568 s | 60.326 s | 0.880 s | 654 BAD; 525,600 ran |
| Historical Z-score, 6h | 31.125 s | 301.050 s | 4.825 s | 953 BAD; 525,600 ran |

Native annual variance in 65 cores also matches the monolithic call and takes
**60.971 s** summed core time, versus
**60.525 s** monolithic. The original Chrome monolithic
measurement was 98.131 s in the previous run. The new browser batching is not
a speed optimization: it adds progress and interruption points while preserving
exact flags. Batch wall times include fingerprint/JSON work and yields; job
wall time additionally includes wrapper/GC and independent boundary validation.

Historical comparison deliberately uses a single native `newest_bad` reference
versus 65 browser calls. The browser repeats the upstream sampled equivalence
guard for every outer call, including the first 33/363 buffers plus distributed
samples. This explains much of the batching overhead; it is not a clean measure
of interpreter speed. The scientific guard was **not disabled or weakened**.
Both historical windows independently pass all 194 boundary positions, in
addition to the whole-array comparison. These historic results differ from
running one Z-score check over the entire DataFrame, so that faster vectorized
operation is not used as a replacement for historical semantics.

#### Cooperative cancellation

- variance: cancellation acknowledged after **1.410 s**, stopped at **16,384/525,600** observations; partial outputs discarded, input and runtime retained.
- historical: cancellation acknowledged after **0.480 s**, stopped at **16,384/525,600** observations; partial outputs discarded, input and runtime retained.

A fresh range check after each cancellation matches native output in the same
runtime. Cancellation is cooperative **between** scientific calls; it cannot
interrupt an executing Python core. The immediate worker termination option is
still available. Wide historical windows have observed batch pauses of nearly
five seconds, so the soft-cancel path is not a subsecond guarantee.

#### Five complete annual load/QC/release cycles

| Cycle | Batched variance wall time | Retained pandas / QC bytes after release | WASM capacity after release | Chrome RSS sum after release | Renderer RSS sum after release | Page V8 used heap after GC |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| 0 | Warm baseline | 0 / 0 | 295.125 MiB | 1655.820 MiB | 1125.473 MiB | 547,924 bytes |
| 1 | 105.448 s | 0 / 0 | 295.125 MiB | 1661.016 MiB | 1129.609 MiB | 548,128 bytes |
| 2 | 105.628 s | 0 / 0 | 295.125 MiB | 1661.996 MiB | 1130.586 MiB | 548,116 bytes |
| 3 | 105.617 s | 0 / 0 | 295.125 MiB | 1662.859 MiB | 1131.449 MiB | 548,176 bytes |
| 4 | 105.715 s | 0 / 0 | 295.125 MiB | 1663.383 MiB | 1131.969 MiB | 548,344 bytes |
| 5 | 105.667 s | 0 / 0 | 295.125 MiB | 1663.867 MiB | 1132.457 MiB | 548,344 bytes |

Every loaded annual DataFrame accounts for **8,409,600 bytes**, plus **4,204,800
bytes** for the retained variance flag array after QC. These go to zero at every
release. Theoretical index/value storage remains the separate 8,409,600-byte
calculation. WASM capacity is constant at **309,460,992 bytes (295.125 MiB)**
through all cycle checkpoints. It is not a measurement of live Python heap.

**Measured RSS growth is small but nonzero.** Between cycle 1 and cycle 5 released
snapshots, the Chrome process RSS sum increases **2,990,080 bytes
(2.852 MiB)** and renderer RSS increases
**2,985,984 bytes (2.848 MiB)**.
The least-squares RSS slope over the five released cycles is about
**0.709 MiB/cycle**. Including the initial warm released
baseline, total RSS increase is **8.047 MiB**. Page V8 used heap changes
only **216 bytes** from cycle 1 to 5; worker V8 heap remains unavailable.

The RSS sum of this instrumented Chrome is approximately
**1.625 GiB** at the last release, far above the WASM capacity and
pandas accounting. This sum includes browser/renderer/GPU/utility processes and
can double-count shared pages. It is not an exact unique physical-memory total,
and the snapshots are post-GC phases rather than continuous peak-RSS samples.
It must not be presented as the Python heap or as an application RAM minimum.

No ever-growing retained source/QC arrays or growing WASM capacity were observed
in five cycles, but **the RSS increase is unresolved**. It could involve allocator
residency/caches, compiled code, worker JavaScript or another retained resource;
these measurements cannot attribute it. A Python/worker allocation profile and
longer controlled repetitions would be needed to distinguish a leak from
allocator/cache behavior. This is a material remaining limit, not a memory
stability pass. The initial renderer RSS already reflects scientific-package and
benchmark warm-up; it is not a cold-start memory measurement.

#### Desktop conclusion

The supported scientific path and the two full-year historical configurations
are equivalent to original native SaQC, with usable progress and cooperative
cancellation. VarQC still costs about 105–106 seconds per annual pass, and
six-hour historical batching costs about five minutes because validation is
repeated. Memory release clears the experiment's explicit dataset/QC ownership,
but measured RSS remains large and rises modestly across repetitions. Do not
claim leak-free or production-ready desktop behavior from this test.

Production integration and mobile tests remain intentionally excluded, as
requested. Other historical functions/window combinations, full service-preview
JSON construction, and attribution of the RSS growth remain unvalidated.
