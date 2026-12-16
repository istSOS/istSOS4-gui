"""Verified newest-observation verdicts; unverified configurations stay historical.

Range/NAN call native SaQC once on the relevant series. Constants and regular
variance evaluate SaQC's rolling endpoint predicate, without its backward flag
propagation: at the newest historical observation there are no future windows.
"""
import math
import warnings
import numpy as np
import pandas as pd
import engine
from historical import run


POINTWISE = ('flagRange', 'flagNAN')


def numbers(values):
    missing = np.isin(values, list(engine.NO_DATA))
    if np.any(missing):
        values = values.copy()
        values[missing] = np.nan
    return values


class Checks:
    def __init__(self, workspace, groups, n):
        self.w = workspace
        self.groups = dict(groups)
        self.n = n  # Historical row-cap eligibility is retained, including irregular data.
        self.validated = set()
        self.pointwise = {}

    def evaluate(self, slot, targets):
        """Return (bad, valid, reasons), or None for the historical fallback."""
        c = self.w.options['constraints'][slot - 1]
        kind = c['type']
        if kind not in (*POINTWISE, 'flagConstants', 'flagByVariance'):
            # Z-score startup/roundoff and jump changepoints are buffer-sensitive.
            return None
        w = self.w
        if kind in POINTWISE:
            if slot not in self.pointwise:
                relevant = self.groups[slot]
                ids = w.order[relevant]
                self.pointwise[slot] = run(c, w.times[ids].astype('datetime64[ns]'), numbers(w.values[ids]))
            return self.pointwise[slot][np.searchsorted(self.groups[slot], targets)], np.ones(len(targets), bool), [''] * len(targets)

        window = engine.duration(c['window'])
        # Only this check's trailing temporal window is read for its endpoint statistic.
        left = int(np.searchsorted(w.index, int(w.index[targets[0]]) - window.value))
        right = int(targets[-1]) + 1
        delta = None
        if kind == 'flagByVariance':
            history = w.index[max(0, int(targets[0]) - self.n + 1):right]
            steps = np.diff(history)
            if len(steps) < 2 or not np.all(steps == steps[0]):
                return None  # SaQC infers frequency separately in each historical buffer.
            delta = pd.Timedelta(int(steps[0]), unit='ns')
        if slot not in self.validated:
            # Preserve native parameter validation once, not once per target/core.
            with warnings.catch_warnings():
                warnings.simplefilter('ignore', RuntimeWarning)
                run(c, np.array(['2000-01-01T00', '2000-01-01T01'], dtype='datetime64[ns]'), np.array([1., 2.]))
            self.validated.add(slot)
        times = pd.DatetimeIndex(w.index[left:right])
        data = pd.Series(numbers(w.values[w.order[left:right]]), index=times)
        positions = targets - left
        count = data.rolling(window).count().to_numpy()[positions]
        sampling = engine.sampling_duration(w.options.get('samplingFrequency'))
        # The historical adapter's coverage threshold is 80%, distinct from SaQC min_periods.
        required = c.get('min_periods') or (math.ceil(.8 * window / sampling) if sampling else 1)
        span = w.index[targets] - w.index[np.maximum(targets - self.n + 1, 0)]
        valid = (count >= required) & (span >= window.value)
        reasons = ['' if ok else 'Insufficient history' if elapsed < window.value
                   else f'Insufficient coverage: {int(n)}/{required} values'
                   for ok, elapsed, n in zip(valid, span, count)]
        if kind == 'flagConstants':
            minimum = c.get('min_periods')
            rolling = data.rolling(window, min_periods=2 if minimum is None else minimum)
            bad = (rolling.max() - rolling.min() <= c['thresh']).to_numpy()[positions]
        else:
            from saqc.lib.tools import getApply
            from saqc.lib.ts_operators import varQC
            maxna = c.get('maxna') if c.get('maxna') is not None else np.inf
            group = c.get('maxna_group') if c.get('maxna_group') is not None else np.inf
            rolling = data.rolling(window, min_periods=int(np.ceil(window / delta)))
            with warnings.catch_warnings():
                warnings.simplefilter('ignore', RuntimeWarning)
                stat = getApply(rolling, lambda x: varQC(x, maxna, group))
            bad = (stat < c['thresh']).to_numpy()[positions]
        return bad, valid, reasons
