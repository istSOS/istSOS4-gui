"""Original native SaQC reference for full desktop validation (read-only image)."""
import contextlib
import cProfile
import io
import json
from pathlib import Path
import pstats
import resource
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'ui/public/experiments/pyodide-qc'))
sys.path.insert(0, str(ROOT / 'qc-service'))
import benchmark as b
import desktop as d
import historical
import numpy as np


def timed(call):
    start = time.perf_counter()
    result = call()
    return {'seconds': time.perf_counter()-start, 'result': result}


def main():
    report = {'versions': b.versions(), 'rows': d.SIZE, 'batchSize': d.BATCH}
    logs = io.StringIO()
    with contextlib.redirect_stdout(logs):
        report['fixtures'] = timed(d.fixtures)
        print('Native: halo fixtures passed', file=sys.stderr, flush=True)
        report['create'] = timed(lambda: b.create(d.SIZE))
        frame = b.FRAME
        report['range'] = timed(lambda: b.qc_snapshot(frame, b.CHECKS[0]))
        report['zscore'] = timed(lambda: b.qc_snapshot(frame, b.CHECKS[3]))
        report['varianceMonolithic'] = timed(lambda: b.qc_snapshot(frame, b.CHECKS[6]))
        print('Native: annual monolithic variance completed', file=sys.stderr, flush=True)
        d.begin('variance')
        report['varianceBatches'] = []
        for start in range(0, d.SIZE, d.BATCH):
            report['varianceBatches'].append(timed(lambda: d.variance_batch(start, min(start+d.BATCH, d.SIZE))))
        report['varianceBatched'] = d.summary('variance')
        assert {k: v for k, v in report['varianceBatched'].items() if k != 'rows'} == report['varianceMonolithic']['result']
        print('Native: annual batched variance equivalent', file=sys.stderr, flush=True)
        report['historical'] = {}
        for window in d.WINDOWS:
            start = time.perf_counter()
            n = int(b.pd.Timedelta(window) / b.pd.Timedelta('1min')) + 3
            # Independent reference: one unchanged newest_bad call for ALL targets.
            bad, ran = historical.newest_bad(d.historical_constraint(window), frame.index.to_numpy(), frame.result.to_numpy(), np.arange(d.SIZE), n)
            duration = time.perf_counter()-start
            parts = []
            for i in range(0, d.SIZE, d.BATCH):
                end = min(i+d.BATCH, d.SIZE)
                parts.append({'start': i, 'stop': end, 'badDigest': b.digest(bad[i:end]), 'ranDigest': b.digest(ran[i:end]), 'bad': int(bad[i:end].sum()), 'ran': int(ran[i:end].sum())})
            d.begin('historical')
            d.BAD[:], d.RAN[:], d.NEXT = bad, ran, d.SIZE
            report['historical'][window] = {'seconds': duration, 'result': d.summary('historical'), 'batches': parts, 'boundaries': timed(lambda: d.boundaries(window))}
            assert np.array_equal(d.BAD, bad) and np.array_equal(d.RAN, ran)
            d.abort()
            print('Native: full history ' + window + ' completed in ' + str(round(duration, 2)) + ' s', file=sys.stderr, flush=True)
        profile = cProfile.Profile()
        profile.runcall(b.qc_snapshot, b.generate(20_000), b.CHECKS[6])
        stream = io.StringIO()
        pstats.Stats(profile, stream=stream).strip_dirs().sort_stats('cumulative').print_stats(18)
        report['varianceProfile20k'] = stream.getvalue()
        report['released'] = d.release()
    report['nativePeakRssBytes'] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
    report['diagnosticLog'] = logs.getvalue()
    print(json.dumps(report, allow_nan=False, separators=(',', ':')))


if __name__ == '__main__':
    main()
