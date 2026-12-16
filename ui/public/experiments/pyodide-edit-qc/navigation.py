"""Navigation is a read context, independent of selection, filters and values."""
import math
import numpy as np


def navigate(w, mode='browse', action='first', duration=604800000, overlap=0, at=None, category='failed'):
    if not w.ready:
        raise ValueError('Open a workspace first')
    if action not in ('first', 'previous', 'next', 'last', 'date') or mode not in ('browse', 'issues'):
        raise ValueError('Invalid navigation request')
    duration, overlap = float(duration), float(overlap)
    if not math.isfinite(duration) or duration <= 0 or not math.isfinite(overlap) or not 0 <= overlap < duration:
        raise ValueError('Use a positive duration and an overlap smaller than the window')
    ids = w.order[w.window[w.order]]
    if not len(ids):
        return {'mode': mode, 'total': 0, 'position': 0, 'range': None, 'focus': None}
    lower, upper = float(w.times[ids[0]] / 1e6), float(w.times[ids[-1]] / 1e6)
    old = w.navigation or {}
    focus = None
    if mode == 'browse':
        last = max(lower, upper - duration)
        stride = duration - overlap
        total = int(math.ceil((last - lower) / stride)) + 1
        current = float((old.get('range') or [lower])[0])
        start = lower if action == 'first' else last if action == 'last' else current + (stride if action == 'next' else -stride)
        if action == 'date':
            start = float(at)
            if not math.isfinite(start):
                raise ValueError('Choose a valid date/time')
        start = max(lower, min(start, last))
        end = min(upper, start + duration)
        position = min(total, int(math.ceil((start - lower) / stride)) + 1)
    else:
        if category not in ('failed', 'pending', 'changed', 'selected', 'accepted', 'rejected', 'not_reviewed'):
            raise ValueError('Invalid issue category')
        matches = ids[w._predicates()[category][ids]]
        total = len(matches)
        if not total:
            result = {'mode': mode, 'category': category, 'total': 0, 'position': 0, 'range': None, 'focus': None}
            w.navigation, w.focus = result, None
            result['state'] = w.state()
            return result
        previous = old.get('focus')
        timestamp = w.times[int(previous)] if previous is not None else w.times[matches[0]]
        own = np.flatnonzero(matches == previous) if previous is not None else np.array([], dtype=int)
        offset = int(own[0]) if len(own) else int(np.searchsorted(w.times[matches], timestamp))
        if action == 'first': offset = 0
        elif action == 'last': offset = total - 1
        elif action == 'next': offset = 0 if previous is None else offset + 1 if len(own) else int(np.searchsorted(w.times[matches], timestamp, side='right'))
        elif action == 'previous': offset = offset - 1 if len(own) else int(np.searchsorted(w.times[matches], timestamp, side='left')) - 1
        offset = max(0, min(offset, total - 1))
        focus = int(matches[offset])
        timestamp = float(w.times[focus] / 1e6)
        start, end = max(lower, timestamp - duration / 2), min(upper, timestamp + duration / 2)
        position = offset + 1
    w.selection_anchor = None
    result = {'mode': mode, 'category': category, 'duration':duration, 'overlap':overlap, 'total': int(total), 'position': position,
              'range': [start, end], 'focus': str(focus) if focus is not None else None}
    w.navigation, w.focus = result, focus
    w.table_context = (start, end)
    visible = w.visible_order()
    location = np.flatnonzero(visible == focus) if focus is not None else np.array([], dtype=int)
    result['offset'] = int(location[0]) if len(location) else 0
    result['observation'] = w.exact_row(focus) if focus is not None else None
    result['state'] = w.state()
    return result
