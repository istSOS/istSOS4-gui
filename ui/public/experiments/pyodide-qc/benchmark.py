"""Identical native/browser fixtures and benchmarks; arrays stay in Python.

Only compact hashes, statistics, and <=4000 downsample points cross the worker.
"""
import gc
import hashlib
import io
import json
import time
import unittest
import warnings
from importlib.metadata import version

import numpy as np
import pandas as pd
from saqc import SaQC
import historical
from engine import preview

SEED = 20261127
SIZES = (20_000, 52_560, 525_600, 1_000_000)
CHECKS = [
    {"type": "flagRange", "min": -10, "max": 40},
    {"type": "flagNAN"},
    {"type": "flagConstants", "window": "30min", "thresh": 0, "min_periods": 20},
    {"type": "flagZScore", "window": "30min", "thresh": 3.5, "method": "standard", "center": False, "min_periods": 20},
    {"type": "flagZScore", "window": "30min", "thresh": 3.5, "method": "modified", "center": False, "min_periods": 20},
    {"type": "flagJumps", "window": "5min", "thresh": 6, "min_periods": 1},
    {"type": "flagByVariance", "window": "30min", "thresh": 0.005, "maxna": 5, "maxna_group": 2},
]
FRAME = None


def generate(size):
    minute = np.arange(size)
    rng = np.random.default_rng(SEED)
    values = 12 + 9 * np.sin(2 * np.pi * minute / 525600) + 3 * np.sin(2 * np.pi * minute / 1440) + rng.normal(0, 0.15, size)
    # Round inputs to make the fixture independent of libm's last few bits.
    values = np.round(values, 6)
    values[::997] += 45
    values[::1231] = np.nan
    for start in range(128, size, 27000):
        values[start:start + 80] = 18.0
        values[start + 80:start + 95] = np.nan
    values[size // 2:3 * size // 4] += 5
    values[3 * size // 4:] += np.linspace(0, 6, size - 3 * size // 4)
    return pd.DataFrame({"result": values}, index=pd.date_range("2025-01-01", periods=size, freq="min"))


def digest(values, decimals=8):
    values = np.asarray(values)
    if values.dtype.kind == "f":
        missing = np.isnan(values)
        positive = np.isposinf(values)
        negative = np.isneginf(values)
        finite = np.where(np.isfinite(values), values, 0)
        # Equality of quantized integers implies absolute error < 1e-8.
        integers = np.rint(finite * 10 ** decimals).astype("<i8")
        blob = missing.tobytes() + positive.tobytes() + negative.tobytes() + integers.tobytes()
    else:
        blob = values.astype("<i8").tobytes()
    return hashlib.sha256(blob).hexdigest()


def qc_snapshot(frame, constraint):
    args = {k: v for k, v in constraint.items() if k != "type"}
    qc = getattr(SaQC(frame, scheme="float"), constraint["type"])("result", **args)
    flags = qc.flags["result"].to_numpy()
    return {"flags": digest(flags), "bad": int((flags == 255).sum()),
            "missing": int(np.isnan(qc.data["result"].to_numpy()).sum()),
            "values": digest(qc.data["result"].to_numpy())}


def service_tests():
    import test_engine
    stream = io.StringIO()
    result = unittest.TextTestRunner(stream=stream, verbosity=0).run(unittest.defaultTestLoader.loadTestsFromModule(test_engine))
    assert result.wasSuccessful(), stream.getvalue()
    return {"tests": result.testsRun, "failures": len(result.failures), "errors": len(result.errors)}


def smoke(reference):
    """Small browser compatibility check against the existing native fixture."""
    expected = reference["equivalence"]
    frame = generate(512)
    values = frame.result.to_numpy()
    if digest(values) != expected["input"]:
        raise AssertionError("Synthetic input differs from native reference")
    checks = []
    for i, constraint in enumerate(CHECKS):
        actual = qc_snapshot(frame, constraint)
        if actual != expected["checks"][i]:
            raise AssertionError(f"Native comparison failed: {constraint}")
        checks.append({"type": constraint["type"], "method": constraint.get("method"),
                       "nativeEquivalent": True, **actual})
    # Same irregular time axis and historical context as the native fixture.
    times = frame.index.to_numpy().copy()
    times[256:] += np.timedelta64(2, "h")
    bad, ran = historical.newest_bad(CHECKS[3], times, values, np.arange(512), 33)
    actual = {"bad": digest(bad), "ran": digest(ran), "count": int(bad.sum())}
    if actual != expected["historical"][3]:
        raise AssertionError("Historical output differs from native reference")
    return {"rows": 512, "checks": checks, "historical": {
        "type": "flagZScore", "window": "30min", "targets": 512,
        "nativeEquivalent": True, **actual}, "numericQuantization": 1e-8}


def equivalence():
    frame = generate(512)
    times, values = frame.index.to_numpy(), frame.result.to_numpy()
    # Irregular gap and anomalies straddling external batch boundaries.
    times = times.copy()
    times[256:] += np.timedelta64(2, "h")
    output = {"input": digest(values), "checks": [qc_snapshot(frame, c) for c in CHECKS]}
    output["historical"] = []
    for constraint in CHECKS:
        targets = np.arange(len(frame))
        n = 33
        bad, ran = historical.newest_bad(constraint, times, values, targets, n)
        batched = [historical.newest_bad(constraint, times, values, targets[i:i+64], n) for i in range(0, len(frame), 64)]
        assert np.array_equal(bad, np.concatenate([p[0] for p in batched]))
        assert np.array_equal(ran, np.concatenate([p[1] for p in batched]))
        individual, individual_ran = [], []
        for i in targets:
            try:
                flag = historical.run(constraint, times[max(0, i-n+1):i+1], values[max(0, i-n+1):i+1])[-1]
                individual.append(flag)
                individual_ran.append(True)
            except Exception:
                individual.append(False)
                individual_ran.append(False)
        assert np.array_equal(bad, individual), constraint
        assert np.array_equal(ran, individual_ran), constraint
        output["historical"].append({"bad": digest(bad), "ran": digest(ran), "count": int(bad.sum())})
    invalid = {"type": "doesNotExist"}
    bad, ran = historical.newest_bad(invalid, times, values, np.arange(8), 33)
    assert not bad.any() and not ran.any()
    output["failed_buffers"] = {"bad": digest(bad), "ran": digest(ran)}
    rows = [{"key": str(i), "time": pd.Timestamp(t).isoformat() + "Z", "ts": int(t.astype("datetime64[ms]").astype(int)), "result": (None if np.isnan(v) else float(v)), "resultQuality": 63, "scope": "window"} for i, (t, v) in enumerate(zip(times[:128], values[:128]))]
    # Sentinel normalization, human review and pending history are owned by engine.py.
    for i, v in enumerate([None, 999.9, -999, -9999, -999.9, -999.99]):
        rows[i]["result"] = v
    output["service_previews"] = [preview(rows, [c], [1], "PT1M", target_keys=[str(i) for i in range(128)], include_affected=False) for c in CHECKS]
    output["correction"] = digest(values * 1.02 - 0.5)
    output["interpolation"] = digest(frame.result.interpolate(method="linear", limit_area="inside").to_numpy())
    from fastdtw import fastdtw
    distance, path = fastdtw([1., 2., 3., 4.], [1., 2., 2.5, 4.])
    output["dtw_fixture"] = {"distance": distance, "path": path}
    output["service_tests"] = service_tests()
    return output


def memory():
    gc.collect()
    return {"dataframeAccountedBytes": int(FRAME.memory_usage(index=True, deep=True).sum()) if FRAME is not None else 0,
            "theoreticalIndexAndValueBytes": len(FRAME) * 16 if FRAME is not None else 0}


def create(size):
    global FRAME
    if size not in SIZES:
        raise ValueError("Unsupported benchmark size")
    FRAME = None
    gc.collect()
    FRAME = generate(size)
    return {"rows": len(FRAME), "seed": SEED, "input": digest(FRAME.result.to_numpy()), "missing": int(FRAME.result.isna().sum()), **memory()}


def minmax(series, limit=4000):
    count = max(1, limit // 2)
    edges = np.linspace(0, len(series), count + 1, dtype=int)
    values = series.to_numpy()
    chosen = set()
    for a, b in zip(edges[:-1], edges[1:]):
        part = values[a:b]
        if len(part) and not np.isnan(part).all():
            chosen.update([a + int(np.nanargmin(part)), a + int(np.nanargmax(part))])
        elif len(part):
            chosen.add(a)
    indices = np.array(sorted(chosen), dtype=int)
    points = [[int(series.index[i].value // 1_000_000), None if np.isnan(values[i]) else float(values[i])] for i in indices]
    assert len(points) <= limit
    return {"points": points, "pointCount": len(points), "selectedIndices": digest(indices)}


def historical_batch(window, start=0, stop=128):
    # All targets retain the original full arrays and global positions.
    n = int(pd.Timedelta(window) / pd.Timedelta("1min")) + 3
    targets = np.unique(np.r_[np.arange(min(96, len(FRAME))), np.linspace(0, len(FRAME)-1, 160).astype(int), [127, 128, 255, 256]])
    targets = targets[targets < len(FRAME)]
    constraint = {"type": "flagZScore", "window": window, "method": "standard", "thresh": 3.5, "center": False, "min_periods": 5}
    selected = targets[start:stop]
    bad, ran = historical.newest_bad(constraint, FRAME.index.to_numpy(), FRAME.result.to_numpy(), selected, n)
    return {"window": window, "targets": len(selected), "bad": int(bad.sum()), "ran": int(ran.sum()), "badDigest": digest(bad), "ranDigest": digest(ran), "totalTargets": len(targets)}


def operation(name):
    if FRAME is None:
        raise ValueError("Create a dataset first")
    if name.startswith("check:"):
        return qc_snapshot(FRAME, CHECKS[int(name.split(":")[1])])
    if name == "correction":
        return {"values": digest(FRAME.result.to_numpy() * 1.02 - 0.5)}
    if name == "interpolation":
        result = FRAME.result.interpolate(method="linear", limit_area="inside").to_numpy()
        return {"values": digest(result), "remainingMissing": int(np.isnan(result).sum())}
    if name == "downsample":
        return minmax(FRAME.result)
    raise ValueError("Unknown operation: " + name)


def versions():
    import sys
    return {"python": sys.version, **{p: version(p) for p in ["saqc", "fastdtw", "numpy", "pandas", "scipy", "matplotlib", "scikit-learn", "pyarrow", "pydantic", "Click", "docstring_parser", "fancy-collections", "outlier-utils", "typing_extensions"]}}


warnings.filterwarnings("ignore", category=FutureWarning)
