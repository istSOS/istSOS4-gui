"""Functional/scientific regressions against the validated preview, no benchmarks."""
import json
import math
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path[:0] = [str(ROOT / 'ui/public/experiments/pyodide-edit-qc'), str(ROOT / 'ui/public/experiments/pyodide-qc')]
import numpy as np
import pandas as pd
import engine
from workspace import Workspace


def fixture(values, checks, quality=15, history=0, irregular=False):
    workspace = Workspace()
    workspace.configure({'constraints': checks, 'qualityMode': 'bitmask', 'samplingFrequency': 'PT1M',
                         'runnableSlots': list(range(1, len(checks) + 1)), 'missingValues': list(engine.NO_DATA)})
    rows = []
    for i, value in enumerate(values):
        time = pd.Timestamp('2025-01-01T00:00:00Z') + pd.Timedelta(minutes=i, seconds=(i % 3) * 7 if irregular else 0)
        rows.append({'@iot.id': 9007199254740993 + i, 'phenomenonTime': time.isoformat(), 'result': value, 'resultQuality': quality})
    if history:
        workspace.append(json.dumps({'value': rows[:history]}), scope='history')
    batch = workspace.append(json.dumps({'value': rows[history:]}))
    # Science tests use known valid fixture masks, not an independent QC decoder.
    for token, code in workspace.qualityCodes.items():
        workspace.classify_quality([[code, 'unknown', {'mask': int(json.loads(token))}]])
    workspace.finalize()
    return workspace


def finish(workspace):
    while not workspace.job.progress()['done']:
        workspace.qc_step()
    workspace.classify_quality([[code, 'unknown', {'mask': int(token)}] for code, token in workspace.qc_quality_values()], staged=True)
    return workspace.commit_qc()


def reference(workspace, checks, slots):
    rows = [{'key': str(i), 'ts': float(workspace.times[i] / 1e6),
             'time': pd.Timestamp(workspace.times[i], tz='UTC').isoformat(),
             'result': float(workspace.values[i]) if np.isfinite(workspace.values[i]) else None,
             'resultQuality': json.loads(workspace.exact_row(i)['resultQuality']),
             'scope': 'window' if workspace.window[i] else 'history'} for i in workspace.order]
    return engine.preview(rows, checks, slots, 'PT1M', target_keys=[str(i) for i in workspace.order if workspace.window[i]], include_affected=False, repair_unknown_quality=True)


class LocalQcTests(unittest.TestCase):
    def test_all_supported_scientific_checks_match_across_small_core_boundaries(self):
        checks = [
            {'type': 'flagRange', 'min': 0, 'max': 10}, {'type': 'flagNAN'},
            {'type': 'flagConstants', 'window': '3min', 'thresh': 0, 'min_periods': 2},
            {'type': 'flagJumps', 'window': '3min', 'thresh': 3, 'min_periods': 1},
            {'type': 'flagZScore', 'window': '3min', 'thresh': 2, 'center': False, 'method': 'standard', 'min_periods': 2},
            {'type': 'flagZScore', 'window': '3min', 'thresh': 2, 'center': False, 'method': 'modified', 'min_periods': 2},
            {'type': 'flagByVariance', 'window': '3min', 'thresh': .01},
        ]
        values = [5 + math.sin(i / 4) for i in range(72)]
        values[15:24] = [5] * 9
        values[33], values[34], values[51] = 25, None, -999
        for check in checks:
            with self.subTest(check=check):
                workspace = fixture(values, [check], history=8, irregular=True)
                expected = reference(workspace, [check], [1])
                original = workspace.quality.copy()
                workspace.begin_qc([1], 'all')
                workspace.job.batch_size = 13
                workspace.qc_step()
                np.testing.assert_array_equal(workspace.current_quality, original)
                finish(workspace)
                for result in expected['results']:
                    key = int(result['key'])
                    actual = json.loads(workspace.qualityTokens[int(workspace.current_quality[key])])
                    self.assertEqual(actual, result['resultQuality'])
                    self.assertEqual(workspace.draft_rows([key])[str(key)]['outcomes'], result['outcomes'])
                self.assertFalse(np.any(workspace.has_draft[:8]))
                self.assertEqual(workspace.metadata()['count'], len(values) - 8)

    def test_full_core_boundary_keeps_original_values_and_history(self):
        checks = [{'type': 'flagRange', 'min': 0, 'max': 10}, {'type': 'flagConstants', 'window': '5min', 'thresh': 0},
                  {'type': 'flagZScore', 'window': '5min', 'thresh': 3, 'method': 'standard', 'center': False, 'min_periods': 3}]
        values = [5 + math.sin(i / 9) for i in range(540)]
        values[510:517] = [20] * 7
        workspace = fixture(values, checks, quality=255, history=9)
        expected = reference(workspace, checks, [1, 2, 3])
        raw = bytes(workspace.raw)
        workspace.begin_qc([1, 2, 3], 'all')
        finish(workspace)
        for result in expected['results']:
            self.assertEqual(json.loads(workspace.qualityTokens[int(workspace.current_quality[int(result['key'])])]), result['resultQuality'])
        self.assertEqual(bytes(workspace.raw), raw)
        self.assertEqual(workspace.page(0, 1)['rows'][0]['@iot.id'], str(9007199254740993 + 9))

    def test_selected_slots_retain_unexecuted_pairs_and_human_flags_even_for_missing_data(self):
        checks = [{'type': 'flagRange', 'min': 0, 'max': 10}, {'type': 'flagNAN'}]
        original = 3 | (3 << 2) | (2 << 4) | (3 << 6)
        workspace = fixture([5, 25, None], checks, quality=str(original))
        workspace.select(keys=['0', '2'])
        raw = bytes(workspace.raw)
        workspace.begin_qc([1], 'selected')
        finish(workspace)
        first = workspace.qualityTokens[int(workspace.current_quality[0])]
        self.assertEqual(first, json.dumps(str(original)))
        self.assertFalse(workspace.has_draft[1])
        missing = int(json.loads(workspace.qualityTokens[int(workspace.current_quality[2])]))
        self.assertEqual((missing >> 4) & 3, 2)
        self.assertEqual((missing >> 6) & 3, 3)
        self.assertEqual(missing & 3, 0)
        self.assertEqual(bytes(workspace.raw), raw)

    def test_cancel_and_failure_discard_staging_without_mutating_workspace(self):
        checks = [{'type': 'flagRange', 'min': 0, 'max': 10}]
        workspace = fixture([25] * 520, checks)
        workspace.select(keys=['0', '1'])
        before = workspace.state()
        original = workspace.current_quality.copy()
        workspace.begin_qc([1], 'all')
        workspace.job.batch_size = 256
        workspace.qc_step()
        with self.assertRaises(ValueError): workspace.commit_qc()
        workspace.abort_qc()
        np.testing.assert_array_equal(workspace.current_quality, original)
        self.assertEqual(workspace.state(), before)
        workspace.begin_qc([1], 'all')
        workspace.job.batch_size = 256
        workspace.qc_step()
        with patch.object(engine, 'preview', side_effect=RuntimeError('injected failure')):
            with self.assertRaises(RuntimeError): workspace.qc_step()
        workspace.abort_qc()
        np.testing.assert_array_equal(workspace.current_quality, original)
        self.assertFalse(np.any(workspace.has_draft))
        self.assertEqual(workspace.state(), before)

    def test_failed_commit_preparation_and_invalid_configuration_are_atomic(self):
        workspace = fixture([25, 5], [{'type': 'flagRange', 'min': 0, 'max': 10}])
        before = workspace.current_quality.copy()
        workspace.begin_qc([1], 'all')
        while not workspace.job.progress()['done']:
            workspace.qc_step()
        workspace.classify_quality([[code, 'unknown', {'mask': int(token)}] for code, token in workspace.qc_quality_values()], staged=True)
        with patch.object(Workspace, 'state', side_effect=RuntimeError('counter failure')):
            with self.assertRaises(RuntimeError): workspace.commit_qc()
        np.testing.assert_array_equal(workspace.current_quality, before)
        workspace.abort_qc()
        workspace.options['constraints'][0]['min'] = 100
        with self.assertRaises(ValueError): workspace.begin_qc([1], 'all')
        np.testing.assert_array_equal(workspace.current_quality, before)
        self.assertIsNone(workspace.job)

    def test_repeated_slot_execution_uses_working_flags_without_losing_previous_results(self):
        checks = [{'type': 'flagRange', 'min': 0, 'max': 10}, {'type': 'flagNAN'}]
        original = 3 | (3 << 2) | (2 << 4) | (3 << 6)
        workspace = fixture([25, 5], checks, quality=original)
        workspace.begin_qc([1], 'all')
        finish(workspace)
        first = int(json.loads(workspace.qualityTokens[int(workspace.current_quality[0])]))
        self.assertEqual((first >> 2) & 3, 2)
        workspace.begin_qc([2], 'all')
        finish(workspace)
        second = int(json.loads(workspace.qualityTokens[int(workspace.current_quality[0])]))
        self.assertEqual((second >> 2) & 3, 2)
        self.assertEqual((second >> 4) & 3, 3)
        self.assertEqual((second >> 6) & 3, 3)
        outcomes = workspace.draft_rows([0])['0']['outcomes']
        self.assertEqual({item['slot'] for item in outcomes}, {0, 1, 2})
        self.assertEqual(workspace.exact_row(0)['resultQuality'], str(original))

    def test_run_all_ignores_display_filter_and_preserves_scope(self):
        workspace = fixture([25, 5, 25], [{'type': 'flagRange', 'min': 0, 'max': 10}])
        workspace.filter('changed')
        self.assertEqual(workspace.page()['total'], 0)
        self.assertEqual(workspace.selection_summary()['count'], 0)
        self.assertEqual(workspace.begin_qc([1], 'all')['total'], 3)
        result = finish(workspace)
        self.assertEqual(result['checked'], 3)
        self.assertEqual(result['state']['activeFilter'], 'changed')
        self.assertEqual(result['state']['filteredCount'], 2)

    def test_one_check_per_core_preserves_multi_check_results_and_cancellation(self):
        checks = [{'type':'flagRange','min':0,'max':10},
                  {'type':'flagConstants','window':'3min','thresh':0,'min_periods':2},
                  {'type':'flagZScore','window':'3min','thresh':2,'method':'standard','center':False,'min_periods':2}]
        values = [5 + math.sin(i/4) for i in range(90)]
        values[22], values[40] = 25, None
        w = fixture(values, checks, quality=255, history=9, irregular=True)
        expected = reference(w, checks, [1,2,3])
        w.begin_qc([1,2,3],'all')
        real_preview = engine.preview
        calls = []
        def record(*args, **kwargs):
            calls.append((args[2], len(kwargs['target_keys']), len(args[0])))
            return real_preview(*args, **kwargs)
        with patch.object(engine,'preview',side_effect=record):
            w.qc_step()
            self.assertEqual(w.job.progress()['processed'],0)
            self.assertFalse(w.has_draft.any())
            finish(w)
        self.assertEqual([slots for slots,_,_ in calls],[[],[],[3]])
        self.assertEqual([context for _,_,context in calls],[81,81,86])
        self.assertTrue(all(n == 81 for _,n,_ in calls))
        for row in expected['results']:
            i=int(row['key'])
            self.assertEqual(json.loads(w.qualityTokens[int(w.current_quality[i])]),row['resultQuality'])
            self.assertEqual(w.draft_rows([i])[str(i)]['outcomes'],row['outcomes'])
        before = w.current_quality.copy(), w.pending.copy(), len(w.provenance)
        w.begin_qc([1,2,3],'all'); w.qc_step(); w.abort_qc()
        np.testing.assert_equal(w.current_quality,before[0]); np.testing.assert_equal(w.pending,before[1])
        self.assertEqual(len(w.provenance),before[2])

    def test_invalid_slots_duplicate_times_and_service_mode_are_safe_errors(self):
        workspace = fixture([1, 2], [{'type': 'flagRange', 'min': 0, 'max': 10}])
        with self.assertRaises(ValueError): workspace.begin_qc([], 'all')
        with self.assertRaises(ValueError): workspace.begin_qc([2], 'all')
        workspace.options['qualityMode'] = 'service'
        with self.assertRaises(ValueError): workspace.begin_qc([1], 'all')
        workspace.options['qualityMode'] = 'bitmask'
        workspace.index[1] = workspace.index[0]
        with self.assertRaises(ValueError): workspace.begin_qc([1], 'all')
        self.assertIsNone(workspace.job)


if __name__ == '__main__':
    unittest.main()
