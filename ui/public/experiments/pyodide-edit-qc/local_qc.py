"""Atomic local QC staging with verified per-check execution and historical fallback.

Scientific strategies live in local_checks. The unchanged historical engine also
owns mask repair and remains the fallback for buffer-sensitive configurations.
"""
import math
import json
from importlib.metadata import version

import numpy as np
import pandas as pd
import engine
from historical import ROWS_PER_CALL
from local_checks import Checks


class Job:
    def __init__(self, workspace, slots, scope, commit_message=None):
        self.workspace = workspace
        self.constraints = workspace.options.get('constraints') or []
        if workspace.options.get('qualityMode') != 'bitmask' or not 1 <= len(self.constraints) <= 4:
            raise ValueError('QC requires this Datastream’s stored bitmask checks')
        allowed = workspace.options.get('runnableSlots', [])
        if not slots or any(type(slot) is not int or slot not in allowed for slot in slots):
            raise ValueError('Choose runnable checks from the stored configuration')
        if scope not in ('all', 'selected', 'affected'):
            raise ValueError('Invalid QC scope')
        self.slots = sorted(set(slots))
        for slot in self.slots:
            engine.validate_constraint(self.constraints[slot - 1])
        target_mask = workspace.window & (workspace.selected if scope == 'selected' else True)
        if np.any(workspace.times == pd.NaT.value):
            raise ValueError('Resolve invalid observation timestamps before checking')
        if len(workspace.index) > 1 and np.any(np.diff(workspace.index) <= 0):
            raise ValueError('Duplicate timestamps: resolve these before checking')
        self.scope = scope
        targets = np.flatnonzero(target_mask[workspace.order])
        groups = [(slot, np.flatnonzero((workspace.window & ((workspace.pending & (1 << slot)) != 0))[workspace.order])
                   if scope == 'affected' else targets) for slot in self.slots]
        self.targets = np.concatenate([ids for _, ids in groups])
        self.target_slots = np.concatenate([np.full(len(ids), slot, dtype='uint8') for slot, ids in groups])
        self.checked_count = len(np.unique(self.targets))
        if not len(self.targets):
            raise ValueError('No observations selected for QC')
        from provenance import qc_parameters, default_message, message
        self.operation_parameters = qc_parameters(workspace, self.slots, scope)
        self.commit_message = message(default_message('qc', self.operation_parameters) if commit_message is None else commit_message)
        self.sampling = workspace.options.get('samplingFrequency')
        sampling = engine.sampling_duration(self.sampling)
        windows = [engine.duration(c['window']) for c in self.constraints
                   if isinstance(c.get('window'), str) and engine.WINDOW.fullmatch(c['window'])]
        self.n = math.ceil(max(windows) / sampling) + 3 if windows and sampling else 50
        if self.n > 20000:
            raise ValueError('Configured history exceeds 20,000 observations')
        # One check per step amortizes SaQC setup and historical sample validation
        # over larger bounded cores, with a cancellation checkpoint between checks.
        self.batch_size = max(1, min(2048, ROWS_PER_CALL // self.n))
        self.execution = Checks(workspace, groups, self.n)
        self.position = 0
        self.quality = workspace.current_quality.copy()
        self.has_draft = workspace.has_draft.copy()
        self.quality_pending = workspace.quality_pending.copy()
        self.stale = workspace.stale.copy()
        self.pending = workspace.pending.copy()
        mask_lookup = np.array([workspace.qualityInfo.get(code, {}).get('mask')
                                if workspace.qualityInfo.get(code, {}).get('mask') is not None else -1
                                for code in range(len(workspace.qualityCodes) + 1)], dtype='int64')
        self.masks = mask_lookup[workspace.current_quality]
        self.states = workspace.outcome_states.copy()
        self.reasons = workspace.reason_codes.copy()
        self.reason_texts = list(workspace.reason_texts)
        self.reason_lookup = {text: code for code, text in enumerate(self.reason_texts)}
        self.new_quality = []
        self.new_tokens = {}
        self.classifications = {}
        self.warnings = []

    def progress(self):
        affected = self.scope == 'affected'
        # All/selected observations are complete only after their final chosen check.
        processed = self.position if affected else max(0, self.position - len(self.targets) + self.checked_count)
        return {'processed': processed, 'total': len(self.targets) if affected else self.checked_count,
                'done': self.position == len(self.targets), 'unit': 'checks' if affected else 'observations'}

    def _code(self, mask, index):
        workspace = self.workspace
        original = workspace.qualityTokens[int(workspace.quality[index])]
        raw = json.loads(original)
        # Match commitDrafts: a numerically unchanged flag keeps its exact source representation.
        if raw is not None:
            try:
                if engine.mask(raw, 4) == mask:
                    return int(workspace.quality[index])
            except (ValueError, OverflowError):
                pass
        token = str(mask)
        if token in workspace.qualityCodes:
            return workspace.qualityCodes[token]
        if token not in self.new_tokens:
            code = len(workspace.qualityCodes) + len(self.new_tokens) + 1
            self.new_tokens[token] = code
            self.new_quality.append([code, token])
        return self.new_tokens[token]

    def step(self):
        if self.position == len(self.targets):
            return self.progress()
        workspace = self.workspace
        first = int(self.targets[self.position])
        slots = [int(self.target_slots[self.position])]
        stop = self.position + 1
        while stop < min(len(self.targets), self.position + self.batch_size) and self.targets[stop] < first + self.batch_size and self.target_slots[stop] == slots[0]:
            stop += 1
        targets = self.targets[self.position:stop]
        evaluated = self.execution.evaluate(slots[0], targets)
        left, right = max(0, first - self.n + 1), int(targets[-1]) + 1
        row_positions = range(left, right) if evaluated is None else targets
        rows = []
        for position in row_positions:
            i = int(workspace.order[position])
            rows.append({
                'key': str(i), 'ts': float(workspace.times[i] / 1e6),
                'time': pd.Timestamp(workspace.times[i], tz='UTC').isoformat(),
                'result': float(workspace.values[i]) if np.isfinite(workspace.values[i]) else None,
                'resultQuality': int(self.masks[i]) if self.masks[i] >= 0 else json.loads(workspace.qualityTokens[int(workspace.current_quality[i])]),
                'scope': 'window' if workspace.window[i] else 'history',
                'staleSlots': [slot for slot in range(1, len(self.constraints) + 1) if self.stale[i] & (1 << slot)],
            })
        result = engine.preview(rows, self.constraints, slots if evaluated is None else [], self.sampling,
                                target_keys=[str(workspace.order[p]) for p in targets],
                                edited_keys=[row['key'] for row in rows if workspace.value_modified[int(row['key'])] and workspace.quality_pending[int(row['key'])]],
                                include_affected=False, repair_unknown_quality=True)
        if evaluated is not None:
            bad, valid, reasons = evaluated
            for k, checked in enumerate(result['results']):
                i = int(checked['key'])
                missing = not np.isfinite(workspace.values[i]) or workspace.values[i] in engine.NO_DATA
                state = (2 if bad[k] else 3) if valid[k] and not missing else 0
                checked['outcomes'].append({'slot': slots[0], 'state': state,
                                            'reason': 'No data' if missing else reasons[k] or ('Failed' if state == 2 else 'Passed')})
                if checked['resultQuality'] != 0:
                    checked['resultQuality'] = engine.set_slot(checked['resultQuality'], slots[0], state)
        failures = [warning for warning in result['warnings'] if warning.startswith('Slot ')]
        if failures:
            raise ValueError('; '.join(failures))
        if len(result['results']) != len(targets):
            raise ValueError('QC returned an incomplete batch')
        for checked in result['results']:
            i = int(checked['key'])
            mask = checked['resultQuality']
            # Preserve unexecuted pairs/human decisions in a valid working mask.
            old_mask = int(self.masks[i])
            if old_mask >= 0:
                merged = int(old_mask)
                for outcome in checked['outcomes']:
                    merged = engine.set_slot(merged, outcome['slot'], outcome['state'])
                mask = merged
            self.masks[i] = mask
            self.quality[i] = self._code(mask, i)
            self.has_draft[i] = True
            self.quality_pending[i] = False
            for outcome in checked['outcomes']:
                if outcome['slot'] == 0:
                    continue
                bit = 1 << outcome['slot']
                if outcome['state'] in (2, 3):
                    self.pending[i] &= 255 ^ bit
                    self.stale[i] &= 255 ^ bit
                else:
                    self.pending[i] |= bit
            for outcome in checked['outcomes']:
                text = outcome['reason']
                if text not in self.reason_lookup:
                    self.reason_lookup[text] = len(self.reason_texts)
                    self.reason_texts.append(text)
                slot = outcome['slot']
                self.states[slot, i] = outcome['state']
                self.reasons[slot, i] = self.reason_lookup[text]
        for warning in result['warnings']:
            if warning not in self.warnings and len(self.warnings) < 32:
                self.warnings.append(warning)
        self.position = stop
        return self.progress()

    def commit(self):
        if self.position != len(self.targets):
            raise ValueError('Incomplete QC cannot be published')
        if any(code not in self.classifications for code, _ in self.new_quality):
            raise ValueError('QC quality classifications are incomplete')
        workspace = self.workspace
        codes = {**workspace.qualityCodes, **self.new_tokens}
        tokens = {**workspace.qualityTokens, **{code: token for code, token in self.new_quality}}
        labels = {**workspace.qualityClasses, **{code: value[0] for code, value in self.classifications.items()}}
        info = {**workspace.qualityInfo, **{code: value[1] for code, value in self.classifications.items()}}
        prepared = dict(pending=self.pending, current_quality=self.quality, has_draft=self.has_draft, stale=self.stale, quality_pending=self.quality_pending,
                        outcome_states=self.states, reason_codes=self.reasons, reason_texts=self.reason_texts,
                        qualityCodes=codes, qualityTokens=tokens, qualityClasses=labels, qualityInfo=info,
                        _predicate_cache=None, job=None, revision=workspace.revision + 1)
        from provenance import stage_operation
        changed = np.flatnonzero(workspace.window & (self.quality != workspace.current_quality))
        prepared.update(stage_operation(workspace, changed, 'qc', self.operation_parameters, self.commit_message, workspace.revision + 1, after=prepared))
        if self.scope != 'all':
            # Select what was just checked, so the page can list it.
            checked = np.zeros(len(workspace.selected), dtype='bool')
            checked[workspace.order[np.unique(self.targets)]] = True
            prepared.update(selected=checked, selection_anchor=None,
                            selection_revision=workspace.selection_revision + (not np.array_equal(checked, workspace.selected)))
        # Prepare derived masks/counters too: a failed refresh must not publish flags.
        staged_view = object.__new__(type(workspace))
        staged_view.__dict__ = {**workspace.__dict__, **prepared}
        result = {'state': staged_view.state(), 'checked': self.checked_count, 'scope': self.scope,
                  'warnings': self.warnings, 'engineVersion': version('saqc')}
        prepared['_predicate_cache'] = staged_view._predicate_cache
        # No awaits/messages/readers occur at this publication point.
        workspace.__dict__.update(prepared)
        return result
