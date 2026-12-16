"""Session corrections: exact decimal tokens, immutable originals, atomic publication."""
import json
from decimal import Decimal, InvalidOperation, localcontext
import numpy as np
import pandas as pd


def decimal(value):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError('Enter a finite numerical parameter')
    try:
        number = Decimal(str(value))
    except InvalidOperation as error:
        raise ValueError('Enter a finite numerical parameter') from error
    if not number.is_finite() or abs(number.adjusted()) > 308 or len(number.as_tuple().digits) > 1000:
        raise ValueError('Parameter exceeds supported numerical precision/range')
    return number


def token_decimal(token):
    value = json.loads(token, parse_float=Decimal, parse_int=Decimal)
    if isinstance(value, bool) or not isinstance(value, (str, Decimal)):
        raise InvalidOperation('Not a numerical token')
    return Decimal(value)


def timestamp_ns(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('Choose a valid timestamp')
    try:
        stamp = pd.Timestamp(value)
        stamp = stamp.tz_localize('UTC') if stamp.tzinfo is None else stamp.tz_convert('UTC')
        if pd.isna(stamp): raise ValueError('Invalid timestamp')
        return stamp.value
    except (ValueError, OverflowError) as error:
        raise ValueError('Choose a valid timestamp within the workspace time range') from error


def decimal_context(context, operands):
    context.prec = max(50, sum(len(p.as_tuple().digits) + abs(p.as_tuple().exponent) for p in operands) + max(abs(p.adjusted()) for p in operands) + 20)


def drift_interval(parameters):
    return timestamp_ns(parameters.get('start')), timestamp_ns(parameters.get('end'))


def drift_curve(parameters):
    model = parameters.get('model', 'linear')
    if model not in ('linear', 'exponential', 'quadratic'):
        raise ValueError('Choose a drift model')
    keys = ('initial', 'final')
    if model != 'linear':
        keys += ('curvature' if model == 'exponential' else 'midpoint',)
    offsets = {key: decimal(parameters.get(key)) for key in keys}
    initial, final = offsets['initial'], offsets['final']

    def delta(ratio):
        if ratio == 0: return Decimal(0)
        if ratio == 1: return final - initial
        if model == 'exponential' and (c := offsets['curvature']):
            # Equivalent to expm1(c*r)/expm1(c), with nonpositive exponents.
            if c > 0:
                ratio = (c * (ratio - 1)).exp() * (1 - (-c * ratio).exp()) / (1 - (-c).exp())
            else:
                ratio = (1 - (c * ratio).exp()) / (1 - c.exp())
        change = (final - initial) * ratio
        if model == 'quadratic':
            change += 4 * (offsets['midpoint'] - (initial + final) / 2) * ratio * (1 - ratio)
        return change

    return offsets, delta


def drift_definition(w, parameters):
    start, end = drift_interval(parameters)
    if end < start:
        raise ValueError('Drift end must be later than start')
    lo = np.searchsorted(w.index, start, side='left')
    hi = np.searchsorted(w.index, end, side='right')
    ids = w.order[lo:hi]
    ids = ids[w.window[ids]]
    selected = w.selected[ids]
    # A new segment requires an actual unselected row, regardless of timestamp spacing or missing values.
    segments = int(np.count_nonzero(selected & ~np.r_[False, selected[:-1]])) if len(selected) else 0

    def endpoint(time, offset):
        matching = ids[w.times[ids] == time]
        chosen = matching[w.selected[matching]]
        if len(chosen):
            matching = chosen
        if len(matching) != 1:
            return None, {'status': 'ambiguous' if len(matching) else 'absent'}
        i = int(matching[0])
        if not np.isfinite(w.values[i]):
            return None, {'status': 'missing'}
        source = token_decimal(w.value_tokens.get(i, w.exact_row(i).get('result', 'null')))
        result = {'status': 'available', 'draft': str(source), 'targeted': bool(w.selected[i])}
        if not result['targeted']:
            return source, {**result, 'expected': str(source)}
        try:
            adjustment = decimal(offset)
        except ValueError:
            return source, result
        with localcontext() as context:
            decimal_context(context, [source, adjustment])
            expected = source + adjustment
        if np.isfinite(float(expected)) and float(expected) not in w.missing_values:
            result['expected'] = str(expected)
        return source, result

    first, initial = endpoint(start, parameters.get('initial'))
    last, final = endpoint(end, parameters.get('final'))
    seconds = format(Decimal(end - start).scaleb(-9), 'f').rstrip('0').rstrip('.')
    result = {'seconds': seconds, 'targets': int(np.count_nonzero(selected)), 'segments': segments,
              'endpoints': {'initial': initial, 'final': final}}
    if first is not None and last is not None:
        with localcontext() as context:
            decimal_context(context, [first, last])
            difference = last - first
            result['difference'] = str(difference)
            if end > start and initial['targeted'] and final['targeted']:
                try:
                    result['compensation'] = str(decimal(str(difference.copy_negate())))
                except ValueError:
                    pass
    if end == start:
        return {**result, 'error': 'Drift end must be later than start'}
    try:
        offsets, delta = drift_curve(parameters)
    except ValueError as error:
        return {**result, 'error': str(error)}
    with localcontext() as context:
        decimal_context(context, list(offsets.values()))
        samples = [offsets['initial'] + delta(Decimal(i) / 32) for i in range(33)]
        low, high = min(samples), max(samples)
        return {**result, 'curve': [float((value - low) / (high - low)) if high != low else .5 for value in samples],
                'low': format(low, '.6g'), 'high': format(high, '.6g')}


def prepare_advanced(w, operation, parameters, targets):
    """Return exact parameters and a Python-only proposal calculator for existing rows."""
    if operation.startswith('reference_'):
        from references import prepare_reference
        return prepare_reference(w, operation, parameters, targets)
    if operation in ('missing', 'reject'):
        def propose(position, i, token):
            if operation == 'missing': return 'null', np.nan, None
            info = w.qualityInfo.get(int(w.current_quality[i]), {})
            mask = info.get('mask')
            if mask is None and w.qualityTokens[int(w.current_quality[i])] != 'null':
                return None, None, 'unknown_quality'
            mask = int(mask) if mask is not None else (3 if np.isfinite(w.values[i]) else 0)
            if ((mask >> (2 * (len(w.options.get('constraints') or []) + 1))) & 3) == 2:
                return None, None, 'unchanged'
            return token, w.values[i], None
        return {}, propose, None
    if operation == 'drift':
        start, end = drift_interval(parameters)
        if end <= start:
            raise ValueError('Drift end must be later than start')
        offsets, delta = drift_curve(parameters)
        normalized = {'start': pd.Timestamp(start, tz='UTC').isoformat(), 'end': pd.Timestamp(end, tz='UTC').isoformat(),
                      **{key: str(value) for key, value in offsets.items()}}
        if parameters.get('model', 'linear') != 'linear':
            normalized['model'] = parameters['model']
        def propose(position, i, token):
            if w.times[i] == pd.NaT.value: return None, None, 'invalid_timestamp'
            if not start <= w.times[i] <= end: return None, None, 'outside_interval'
            if not np.isfinite(w.values[i]): return None, None, 'missing_or_invalid'
            source = token_decimal(token)
            with localcontext() as context:
                decimal_context(context, [source, *offsets.values()])
                ratio = Decimal(int(w.times[i]) - start) / Decimal(end - start)
                value = source + offsets['initial'] + delta(ratio)
            return str(value), float(value), None
        return normalized, propose, None
    raw_gap = parameters.get('max_gap_seconds')
    gap = None if raw_gap is None or (isinstance(raw_gap, str) and not raw_gap.strip()) else decimal(raw_gap)
    gap_ns = None
    if gap is not None:
        with localcontext() as context:
            decimal_context(context, [gap])
            scaled = gap * Decimal(1000000000)
            if gap <= 0 or scaled > np.iinfo(np.int64).max or scaled < 1:
                raise ValueError('Choose a positive, representable maximum interpolation gap, or leave it blank')
            gap_ns = int(scaled)
    passed_only = parameters.get('qc_passed_only', False)
    if type(passed_only) is not bool:
        raise ValueError('QC-passed-only anchor mode must be a boolean')
    # Anchor choice is a session preference. Finite draft values need no QC verdict.
    eligible = np.isfinite(w.values) & ~w.selected
    duplicated = np.zeros(w.count, dtype='bool')
    duplicate_positions = np.flatnonzero(np.diff(w.index) == 0)
    duplicated[w.order[duplicate_positions]] = True
    duplicated[w.order[duplicate_positions + 1]] = True
    eligible &= ~duplicated
    automatic_eligible = eligible.copy()
    if passed_only:
        passed_codes = [code for code, info in w.qualityInfo.items() if info.get('automaticPassed', False)]
        automatic_eligible &= np.isin(w.current_quality, passed_codes) & ~w.quality_pending & (w.stale == 0) & (w.pending == 0)
    anchor_ids = w.order[automatic_eligible[w.order]]
    anchor_times = w.times[anchor_ids]
    left = np.full(len(targets), -1, dtype='int64')
    right = left.copy()
    pairs = parameters.get('anchors') or []
    if not isinstance(pairs, list) or len(pairs) > 200:
        raise ValueError('Use at most 200 explicit anchor pairs, or automatic anchors')
    normalized_pairs = []
    resolved_pairs = []
    for pair in pairs:
        if not isinstance(pair, dict): raise ValueError('Choose left and right anchor timestamps')
        ltime, rtime = timestamp_ns(pair.get('left_time')), timestamp_ns(pair.get('right_time'))
        if ltime >= rtime: raise ValueError('Left anchor must be before right anchor')
        endpoints = []
        for time in (ltime, rtime):
            position = int(np.searchsorted(w.index, time))
            if position >= len(w.index) or int(w.index[position]) != time or not eligible[w.order[position]]:
                raise ValueError('Explicit anchors must be existing, unselected, finite observations with unambiguous timestamps')
            endpoints.append(int(w.order[position]))
        resolved_pairs.append((ltime, rtime, *endpoints))
        normalized_pairs.append({'left_time': pd.Timestamp(ltime, tz='UTC').isoformat(), 'right_time': pd.Timestamp(rtime, tz='UTC').isoformat(), 'left_key':str(endpoints[0]), 'right_key':str(endpoints[1])})
    if pairs:
        resolved_pairs.sort()
        if any(a[1] > b[0] for a,b in zip(resolved_pairs, resolved_pairs[1:])):
            raise ValueError('Explicit anchor intervals must not overlap')
        for ltime,rtime,lid,rid in resolved_pairs:
            inside = (w.times[targets] > ltime) & (w.times[targets] < rtime)
            left[inside],right[inside] = lid,rid
    elif len(anchor_ids):
        lpos = np.searchsorted(anchor_times, w.times[targets], side='left') - 1
        rpos = np.searchsorted(anchor_times, w.times[targets], side='right')
        valid_left,valid_right = lpos >= 0,rpos < len(anchor_ids)
        left[valid_left],right[valid_right] = anchor_ids[lpos[valid_left]],anchor_ids[rpos[valid_right]]
    normalized = {'max_gap_seconds': str(gap) if gap is not None else None, 'anchors':normalized_pairs,
                  'anchor_mode':'explicit' if pairs else 'automatic', 'qc_passed_only':passed_only and not bool(pairs)}
    details = {'anchorMode': normalized['anchor_mode'], 'qcPassedOnly': normalized['qc_passed_only'],
               'maxGap': {'seconds': str(gap), 'duration': duration_parts(gap)} if gap is not None else None,
               'intervals': [], 'omittedObservations': 0}
    shown = {}

    def anchor(i):
        if i < 0: return None
        code = int(w.current_quality[i])
        info = w.qualityInfo.get(code, {})
        token = w.value_tokens.get(i, w.exact_row(i).get('result', 'null'))
        quality = (info.get('staleLabel') if w.stale[i] else None) or w.qualityClasses.get(code, 'unknown')
        return {'time': pd.Timestamp(w.times[i], tz='UTC').isoformat(), 'value': str(token_decimal(token)),
                'quality': quality, 'pending': bool(w.pending[i] or w.stale[i] or w.quality_pending[i])}

    def record(l, r, reason):
        key = (l, r, reason)
        if key not in shown:
            if len(shown) == 25:
                details['omittedObservations'] += 1
                return
            span_seconds = Decimal(int(w.times[r]) - int(w.times[l])) / Decimal(1000000000) if l >= 0 and r >= 0 else None
            interval = {'left': anchor(l), 'right': anchor(r), 'reason': reason, 'count': 0,
                        'gap': {'seconds': str(span_seconds), 'duration': duration_parts(span_seconds)} if span_seconds is not None else None}
            shown[key] = interval
            details['intervals'].append(interval)
        shown[key]['count'] += 1

    def propose(position, i, token):
        l,r = int(left[position]),int(right[position])
        reason = None
        if w.times[i] == pd.NaT.value: reason = 'invalid_timestamp'
        elif duplicated[i]: reason = 'ambiguous_timestamp'
        elif l < 0 or r < 0:
            reason = 'outside_anchors' if pairs else 'no_anchors' if l < 0 and r < 0 else 'no_left_anchor' if l < 0 else 'no_right_anchor'
        span = int(w.times[r]) - int(w.times[l]) if l >= 0 and r >= 0 else None
        if reason is None and gap_ns is not None and span > gap_ns: reason = 'gap_too_large'
        record(l, r, reason)
        if reason: return None,None,reason
        a = token_decimal(w.value_tokens.get(l,w.exact_row(l).get('result','null')))
        b = token_decimal(w.value_tokens.get(r,w.exact_row(r).get('result','null')))
        with localcontext() as context:
            decimal_context(context,[a,b])
            ratio = Decimal(int(w.times[i])-int(w.times[l])) / Decimal(span)
            value = a + (b-a)*ratio
        return str(value),float(value),None
    return normalized,propose,details


def duration_parts(seconds):
    """Exact display units; all elapsed-time calculations stay in Python."""
    with localcontext() as context:
        decimal_context(context, [seconds])
        days = int(seconds // 86400)
        rest = seconds - days * 86400
        hours = int(rest // 3600)
        rest -= hours * 3600
        minutes = int(rest // 60)
        rest -= minutes * 60
        text = format(rest, 'f')
        if '.' in text: text = text.rstrip('0').rstrip('.')
    return {'days': days, 'hours': hours, 'minutes': minutes, 'seconds': text}


def stats(values):
    finite = values[np.isfinite(values)]
    return {'count': len(finite), 'min': float(finite.min()) if len(finite) else None,
            'max': float(finite.max()) if len(finite) else None,
            'mean': float(np.sum(finite / len(finite))) if len(finite) else None}


def dependencies(w, touched):
    """Historical newest-target buffers match local_qc.Job; unknown checks invalidate all."""
    from engine import duration, sampling_duration
    constraints = w.options.get('constraints') or []
    sampling = sampling_duration(w.options.get('samplingFrequency'))
    spans = []
    for c in constraints:
        try:
            spans.append(duration(c['window']).value)
        except (KeyError, ValueError):
            pass
    n = int(np.ceil(max(spans) / sampling.value)) + 3 if spans and sampling else 50
    changed = touched[w.order]
    positions = np.arange(len(w.order))
    nearest = np.maximum.accumulate(np.where(changed, positions, -n))
    affected = np.zeros(w.count, dtype='uint8')
    conservative = []
    for slot, c in enumerate(constraints, 1):
        unbounded = c['type'] not in ('flagRange', 'flagNAN') and (np.any(touched & (w.times == pd.NaT.value)) or np.any(np.diff(w.index) <= 0))
        if slot not in w.options.get('runnableSlots', []) or c.get('center') is True or unbounded:
            # shortcut: unvalidated/centred checks invalidate the full interval until exact dependencies are validated.
            mask = w.window.copy()
            conservative.append(slot)
        elif c['type'] in ('flagRange', 'flagNAN'):
            mask = touched.copy()
        else:
            depends = (nearest >= 0) & ((positions - nearest) < n)
            if isinstance(c.get('window'), str):
                span = duration(c['window']).value
                previous = np.maximum(nearest, 0)
                depends &= (w.times[w.order] - w.times[w.order[previous]]) < span
            # Match the validated engine's newest-target history and check window.
            mask = np.zeros(w.count, dtype='bool')
            mask[w.order] = depends
            mask |= touched
        affected[mask & w.window] |= 1 << slot
    return affected, conservative


class Preview:
    def __init__(self, w, operation, parameters, commit_message=None):
        if w.job is not None:
            raise ValueError('Wait for QC to finish')
        if w.options.get('qualityMode') != 'bitmask' or len(w.options.get('constraints') or []) > 4:
            raise ValueError('Corrections require a supported stored bitmask layout')
        if operation not in ('set', 'offset', 'calibrate', 'restore', 'interpolate', 'drift', 'missing', 'reject', 'reference_replace', 'reference_calibrate', 'reference_mean', 'reference_median'):
            raise ValueError('Unknown correction operation')
        targets = np.flatnonzero(w.selected & w.window)
        if not len(targets):
            raise ValueError('Select observations first')
        advanced = operation in ('interpolate','drift','missing','reject') or operation.startswith('reference_')
        if advanced:
            normalized, propose, details = prepare_advanced(w,operation,parameters,targets)
            params = {}
        else:
            required = {'set': ('value',), 'offset': ('b',), 'calibrate': ('a', 'b'), 'restore': ()}[operation]
            params = {key: decimal(parameters.get(key)) for key in required}
            normalized = {key:str(value) for key,value in params.items()}
        self.operation, self.parameters = operation, normalized
        from provenance import default_message, message
        self.commit_message = message(default_message(operation, self.parameters) if commit_message is None else commit_message)
        self.revision, self.selection_revision = w.revision, w.selection_revision
        self.reference_revision = w.reference_revision
        self.classifications, self.new_quality = {}, []
        self.tokens = dict(w.value_tokens)
        values = w.values.copy()
        touched = np.zeros(w.count, dtype='bool')
        skipped = {'missing_or_invalid': 0, 'out_of_range': 0, 'unchanged': 0}
        skipped_examples = []
        for position,i in enumerate(targets):
            original_token = w.exact_row(int(i)).get('result', 'null')
            current_token = w.value_tokens.get(int(i), original_token)
            if not advanced and operation != 'set' and operation != 'restore' and not np.isfinite(w.values[i]):
                skipped['missing_or_invalid'] += 1
                continue
            if advanced:
                token,proposed,reason = propose(position,int(i),current_token)
                if reason:
                    skipped[reason] = skipped.get(reason,0)+1
                    if len(skipped_examples) < 25:
                        row = w.exact_row(int(i))
                        skipped_examples.append({'index': int(i), 'idToken': row.get('@iot.id', row.get('id', 'null')), 'timeToken': row.get('phenomenonTime', 'null'), 'reason': reason})
                    continue
                same = token == current_token if operation == 'missing' else False if operation == 'reject' else token_decimal(token) == token_decimal(current_token) if np.isfinite(w.values[i]) else False
                if operation not in ('missing','reject') and (not np.isfinite(proposed) or proposed in w.missing_values):
                    skipped['out_of_range'] += 1
                    continue
            elif operation == 'restore':
                token = original_token
                proposed = w.original_values[i]
                same = current_token == original_token
            else:
                source = token_decimal(current_token) if operation != 'set' else Decimal(0)
                with localcontext() as context:
                    operands = [source, *params.values()]
                    context.prec = max(50, sum(len(p.as_tuple().digits) + abs(p.as_tuple().exponent) for p in operands) + max(abs(p.adjusted()) for p in operands) + 10)
                    result = params['value'] if operation == 'set' else source + params['b'] if operation == 'offset' else params['a'] * source + params['b']
                    token = str(result)
                    if not result.is_finite() or not np.isfinite(float(result)) or float(result) in w.missing_values:
                        skipped['out_of_range'] += 1
                        continue
                    proposed = float(result)
                    try:
                        same = token_decimal(current_token) == result
                    except (InvalidOperation, ValueError, TypeError):
                        same = False
            if same:
                skipped['unchanged'] += 1
                continue
            touched[i] = True
            values[i] = proposed
            if token == original_token:
                self.tokens.pop(int(i), None)
            else:
                self.tokens[int(i)] = token
        self.indices = np.flatnonzero(touched)
        self.touched = touched
        self.values = values
        value_touched = touched if operation != 'reject' else np.zeros(w.count,dtype='bool')
        affected, conservative = dependencies(w, value_touched) if np.any(value_touched) else (np.zeros(w.count, dtype='uint8'), [])
        self.provenance_targets = np.flatnonzero(touched | (affected != 0))
        self.stale = w.stale | affected
        self.pending = w.pending | affected
        self.quality = w.current_quality.copy()
        self.has_draft = w.has_draft.copy()
        self.quality_pending = w.quality_pending.copy()
        self.states, self.reasons = w.outcome_states.copy(), w.reason_codes.copy()
        self.codes, self.quality_tokens = dict(w.qualityCodes), dict(w.qualityTokens)
        checks = len(w.options.get('constraints') or [])
        for i in np.flatnonzero(touched | (affected != 0)):
            info = w.qualityInfo.get(int(w.current_quality[i]), {})
            mask = info.get('mask')
            if mask is None and (not touched[i] or w.qualityTokens[int(w.current_quality[i])] != 'null'):
                # Unknown source flags stay exact; the existing pending convention requests repair.
                self.quality_pending[i] = True
                self.has_draft[i] = True
                continue
            mask = int(mask) if mask is not None else (3 if operation == 'reject' and np.isfinite(values[i]) else 0)
            if touched[i] and operation == 'reject':
                mask = (mask & ~(3 << (2 * (checks+1)))) | (2 << (2 * (checks+1)))
            elif touched[i]:
                # Match editValues: filled data, pending affected checks, cleared human review.
                source = w.qualityInfo.get(int(w.quality[i]), {}).get('mask')
                data = ((int(source) & 3) if source is not None else (3 if np.isfinite(values[i]) else 0)) if operation == 'restore' else (2 if np.isfinite(values[i]) else 0)
                mask = (mask & ~3) | data
                mask &= ~(3 << (2 * (checks + 1)))
                self.states[0, i], self.reasons[0, i] = 0, 0
            if affected[i] and ((mask >> (2 * (checks + 1))) & 3) == 3:
                # Context-dependent QC became stale, so its previous approval must be reconsidered.
                mask &= ~(3 << (2 * (checks + 1)))
            for slot in range(1, checks + 1):
                if affected[i] & (1 << slot):
                    mask &= ~(3 << (2 * slot))
                    self.states[slot, i], self.reasons[slot, i] = 0, 0
            token = str(mask)
            if token not in self.codes:
                code = len(self.codes) + 1
                self.codes[token], self.quality_tokens[code] = code, token
                self.new_quality.append([code, token])
            self.quality[i] = self.codes[token]
            self.has_draft[i] = True
        self.summary = {'operation': operation, 'parameters': self.parameters, 'affected': len(self.indices),
                        'skipped': int(len(targets) - len(self.indices)), 'reasons': skipped,
                        'current': stats(w.values[self.indices]), 'proposed': stats(values[self.indices]),
                        'revalidation': int(np.count_nonzero(affected)), 'conservativeSlots': conservative,
                        'revision': w.revision, 'commitMessage': self.commit_message, 'skippedExamples':skipped_examples}
        if advanced and details is not None:
            if operation.startswith('reference_'): self.summary.update(details)
            else: self.summary['interpolation'] = details

    def commit(self, w, commit_message=None):
        if self.revision != w.revision or self.selection_revision != w.selection_revision or self.reference_revision != w.reference_revision:
            raise ValueError('Stale preview: workspace or selection changed; preview again')
        if any(code not in self.classifications for code, _ in self.new_quality):
            raise ValueError('Correction quality classifications are incomplete')
        labels = {**w.qualityClasses, **{code: value[0] for code, value in self.classifications.items()}}
        info = {**w.qualityInfo, **{code: value[1] for code, value in self.classifications.items()}}
        modified = np.zeros(w.count, dtype='bool')
        if self.tokens:
            modified[list(self.tokens)] = True
        revision = w.revision + 1
        from provenance import stage_operation
        prepared = dict(values=self.values, value_tokens=self.tokens, value_modified=modified,
                        current_quality=self.quality, stale=self.stale, pending=self.pending, has_draft=self.has_draft, quality_pending=self.quality_pending,
                        outcome_states=self.states, reason_codes=self.reasons, qualityCodes=self.codes,
                        qualityTokens=self.quality_tokens, qualityClasses=labels, qualityInfo=info,
                        revision=revision, correction=None, _predicate_cache=None)
        prepared.update(stage_operation(w, self.provenance_targets, self.operation, self.parameters, self.commit_message if commit_message is None else commit_message, revision, direct_targets=self.indices, after=prepared))
        staged = object.__new__(type(w))
        staged.__dict__ = {**w.__dict__, **prepared}
        state = staged.state()
        prepared['_predicate_cache'] = staged._predicate_cache
        w.__dict__.update(prepared)
        return {'state': state, 'affected': len(self.indices), 'revision': revision}
