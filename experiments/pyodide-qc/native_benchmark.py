"""Run in the existing QC image, mounted read-only; stdout is a JSON artifact."""
import contextlib
import gc
import io
import json
from pathlib import Path
import resource
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "ui/public/experiments/pyodide-qc"))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "qc-service"))
import benchmark as b


def timed(name, call):
    started = time.perf_counter()
    result = call()
    # Do not serialize benchmark downsample arrays into timing/parity reports.
    if isinstance(result, dict):
        result = {k: v for k, v in result.items() if k != "points"}
    return {"operation": name, "seconds": time.perf_counter() - started, "result": result,
            "nativePeakRssBytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024}


def main():
    report = {"versions": b.versions()}
    logs = io.StringIO()
    with contextlib.redirect_stdout(logs):
        report["equivalence"] = b.equivalence()
        if "--equivalence-only" not in sys.argv:
            report["benchmarks"] = []
            for size in b.SIZES[:3]:
                events = [timed("create", lambda: b.create(size))]
                for name in [*("check:" + str(i) for i in range(len(b.CHECKS))), "correction", "interpolation", "downsample"]:
                    events.append(timed(name, lambda: b.operation(name)))
                for window in ["30min", "6h"]:
                    for start in [0, 128]:
                        events.append(timed("historical:" + window + ":" + str(start), lambda: b.historical_batch(window, start, start+128)))
                for repeat in range(5):
                    events.append(timed("repeat:" + str(repeat), lambda: b.operation("check:3")))
                    gc.collect()
                report["benchmarks"].append({"rows": size, "events": events})
    report["diagnosticLog"] = logs.getvalue()
    print(json.dumps(report, allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
