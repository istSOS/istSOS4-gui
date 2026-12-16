"""Desktop validation orchestration. Upstream SaQC/historical algorithms unchanged."""
import gc
import time
import numpy as np
import pandas as pd
from saqc import SaQC
import benchmark as b
import historical

SIZE = 525_600
BATCH = 8192
WINDOWS = ('30min', '6h')
FLAGS = None
BAD = None
RAN = None
NEXT = 0


def frame_required():
    if b.FRAME is None:
        raise ValueError('Create the dataset first')
    return b.FRAME


def flags_for(frame, constraint):
    args = {k: v for k, v in constraint.items() if k != 'type'}
    qc = getattr(SaQC(frame, scheme='float'), constraint['type'])('result', **args)
    values = qc.data['result'].to_numpy()
    assert np.array_equal(values, frame.result.to_numpy(), equal_nan=True), 'QC changed numerical values'
    return qc.flags['result'].to_numpy().copy()


def variance_piece(frame, start, stop, constraint=None):
    constraint = constraint or b.CHECKS[6]
    # statPass flags the whole offending interval, including values preceding
    # its endpoint. Retained core needs both past and future window context.
    step = pd.Timedelta('1min')
    if not frame.index.equals(pd.date_range(frame.index[0], periods=len(frame), freq=step)):
        raise ValueError('This batching experiment requires a regular one-minute index')
    halo = int(np.ceil(pd.Timedelta(constraint['window']) / step))
    left, right = max(0, start-halo), min(len(frame), stop+halo)
    flags = flags_for(frame.iloc[left:right], constraint)
    return flags[start-left:stop-left]


def begin(kind):
    global FLAGS, BAD, RAN, NEXT
    frame = frame_required()
    abort()
    NEXT = 0
    if kind == 'variance':
        FLAGS = np.full(len(frame), -np.inf)
    elif kind == 'historical':
        BAD = np.zeros(len(frame), bool)
        RAN = np.zeros(len(frame), bool)
    else:
        raise ValueError('Unknown batch job')
    return {'rows': len(frame), 'batchSize': BATCH}


def variance_batch(start, stop):
    global NEXT
    frame = frame_required()
    if FLAGS is None or start != NEXT or not start < stop <= len(frame):
        raise ValueError('Non-contiguous variance batch')
    part = variance_piece(frame, start, stop)
    FLAGS[start:stop] = part
    NEXT = stop
    return {'start': start, 'stop': stop, 'flags': b.digest(part), 'bad': int((part == 255).sum())}


def historical_constraint(window):
    return {'type': 'flagZScore', 'window': window, 'method': 'standard',
            'thresh': 3.5, 'center': False, 'min_periods': 5}


def historical_batch(window, start, stop):
    global NEXT
    frame = frame_required()
    if BAD is None or start != NEXT or not start < stop <= len(frame):
        raise ValueError('Non-contiguous historical batch')
    n = int(pd.Timedelta(window) / pd.Timedelta('1min')) + 3
    # Keep full arrays, global target positions and all preceding context.
    targets = np.arange(start, stop)
    bad, ran = historical.newest_bad(historical_constraint(window), frame.index.to_numpy(), frame.result.to_numpy(), targets, n)
    BAD[start:stop], RAN[start:stop] = bad, ran
    NEXT = stop
    return {'start': start, 'stop': stop, 'badDigest': b.digest(bad), 'ranDigest': b.digest(ran),
            'bad': int(bad.sum()), 'ran': int(ran.sum())}


def boundary_positions(size):
    return np.unique(np.r_[0, size-1, *(np.arange(BATCH, size, BATCH)[:, None] + [-1, 0, 1]).ravel()]).astype(int)


def boundaries(window):
    frame = frame_required()
    positions = boundary_positions(len(frame))
    n = int(pd.Timedelta(window) / pd.Timedelta('1min')) + 3
    times, values = frame.index.to_numpy(), frame.result.to_numpy()
    bad, ran = [], []
    for i in positions:
        try:
            bad.append(historical.run(historical_constraint(window), times[max(0, i-n+1):i+1], values[max(0, i-n+1):i+1])[-1])
            ran.append(True)
        except Exception:
            bad.append(False)
            ran.append(False)
    bad, ran = np.array(bad), np.array(ran)
    if BAD is not None:
        assert np.array_equal(BAD[positions], bad), 'Historical BAD differs at batch boundary'
        assert np.array_equal(RAN[positions], ran), 'Historical ran differs at batch boundary'
    return {'count': len(positions), 'positions': b.digest(positions), 'badDigest': b.digest(bad), 'ranDigest': b.digest(ran)}


def summary(kind):
    frame = frame_required()
    if NEXT != len(frame):
        raise ValueError('Incomplete job cannot publish a result')
    if kind == 'variance':
        return {'rows': len(frame), 'flags': b.digest(FLAGS), 'bad': int((FLAGS == 255).sum()),
                'values': b.digest(frame.result.to_numpy()), 'missing': int(frame.result.isna().sum())}
    return {'rows': len(frame), 'badDigest': b.digest(BAD), 'ranDigest': b.digest(RAN),
            'bad': int(BAD.sum()), 'ran': int(RAN.sum())}


def abort():
    global FLAGS, BAD, RAN, NEXT
    FLAGS = BAD = RAN = None
    NEXT = 0
    gc.collect()
    return {'partialResultsDiscarded': True, 'datasetRetained': b.FRAME is not None}


def release():
    b.FRAME = None
    abort()
    return memory()


def memory():
    return {**b.memory(), 'retainedQcArrayBytes': sum(a.nbytes for a in [FLAGS, BAD, RAN] if a is not None)}


def fixtures():
    # Includes plateaus and NaNs crossing cores, near-threshold signals,
    # and series ends; test several core sizes and both short/long windows.
    frame = b.generate(1024)
    frame.iloc[90:180, 0] = 18.
    frame.iloc[125:130, 0] = np.nan
    frame.iloc[500:700, 0] = 10 + np.tile([-.049, .049], 100)
    checks = []
    for window in ('5min', '30min', '6h'):
        c = dict(b.CHECKS[6], window=window)
        expected = flags_for(frame, c)
        for chunk in (32, 127, 512):
            actual = np.concatenate([variance_piece(frame, i, min(len(frame), i+chunk), c) for i in range(0, len(frame), chunk)])
            assert np.array_equal(actual, expected), (window, chunk)
            checks.append({'window': window, 'coreSize': chunk, 'flags': b.digest(actual)})
    return {'varianceHaloCases': checks, 'unchangedValues': b.digest(frame.result.to_numpy())}
