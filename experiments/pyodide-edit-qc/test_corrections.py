"""Scientific/transactional correction fixtures, using the validated pinned engine."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
import numpy as np
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
from test_local_qc import fixture, finish
from workspace import Workspace


def apply(w, operation, parameters=None):
    summary = w.correction_preview(operation, parameters or {})
    w.classify_quality([[code, 'unknown', {'mask': int(token)}] for code, token in w.correction_quality_values()], staged='correction')
    result = w.apply_correction()
    return summary, result


class CorrectionTests(unittest.TestCase):
    checks = [{'type': 'flagRange', 'min': 0, 'max': 10}]

    def test_passed_values_are_editable_and_preview_is_pure_then_atomic(self):
        w = fixture([1, 2, 3], self.checks, quality=63)
        w.select(keys=['1'])
        original = w.exact_row(1).copy()
        before = w.values.copy(), w.current_quality.copy(), w.stale.copy()
        summary = w.correction_preview('offset', {'b': '2.25'})
        self.assertEqual(summary['affected'], 1)
        self.assertEqual(summary['proposed']['mean'], 4.25)
        for array, expected in zip((w.values, w.current_quality, w.stale), before): np.testing.assert_equal(array, expected)
        self.assertEqual(w.revision, 0)
        self.assertEqual(w.series()['preview']['1'], 4.25)
        w.classify_quality([[code, 'unknown', {'mask': int(token)}] for code, token in w.correction_quality_values()], staged='correction')
        result = w.apply_correction()
        self.assertEqual(result['revision'], 1)
        self.assertEqual(w.values.tolist(), [1, 4.25, 3])
        self.assertEqual(w.exact_row(1), original)
        mask = w.qualityInfo[int(w.current_quality[1])]['mask']
        self.assertEqual(mask & 3, 2)
        self.assertEqual((mask >> 2) & 3, 0)
        self.assertEqual((mask >> 4) & 3, 0)
        self.assertEqual(w.stale.tolist(), [0, 2, 0])
        self.assertEqual(w.provenance[-1]['targets'].tolist(), [1])
        self.assertEqual(w.provenance[-1]['parameters'], {'b': '2.25'})
        w.begin_qc([1], 'selected')
        finish(w)
        self.assertEqual(w.values[1], 4.25)
        self.assertEqual(w.stale[1], 0)
        self.assertEqual(w.revision, 2)

    def test_cancellation_stale_selection_revision_and_failed_publish(self):
        w = fixture([1, 2], self.checks)
        w.select(all=True)
        w.correction_preview('set', {'value': '5'})
        w.discard_correction()
        self.assertEqual(w.values.tolist(), [1, 2])
        w.correction_preview('set', {'value': '6'})
        w.select(keys=['1'])
        with self.assertRaisesRegex(ValueError, 'Stale'): w.apply_correction()
        self.assertEqual(w.values.tolist(), [1, 2])
        w.correction_preview('set', {'value': '7'})
        w.classify_quality([[code, 'unknown', {'mask': int(token)}] for code, token in w.correction_quality_values()], staged='correction')
        with patch.object(Workspace, 'state', side_effect=ValueError('injected')):
            with self.assertRaisesRegex(ValueError, 'injected'): w.apply_correction()
        self.assertEqual(w.values.tolist(), [1, 2])
        self.assertEqual(w.revision, 0)
        self.assertEqual(w.provenance, [])

    def test_missing_arithmetic_skips_set_explicitly_fills_and_calibration_is_exact(self):
        w = fixture([None, -999, 2, 3], self.checks)
        w.select(all=True)
        summary, _ = apply(w, 'calibrate', {'a': '2', 'b': '0.1'})
        self.assertEqual(summary['reasons']['missing_or_invalid'], 2)
        np.testing.assert_equal(w.values, [np.nan, np.nan, 4.1, 6.1])
        w.select(keys=['0'])
        apply(w, 'set', {'value': '1.123456789012345678901'})
        self.assertEqual(w.value_tokens[0], '1.123456789012345678901')
        self.assertEqual(w.exact_row(0)['result'], 'null')
        apply(w, 'restore')
        self.assertTrue(np.isnan(w.values[0]))
        self.assertNotIn(0, w.value_tokens)

    def test_historical_neighbours_and_unexecuted_bits_and_restore_do_not_restore_stale_qc(self):
        checks = [*self.checks, {'type': 'flagConstants', 'window': '3min', 'thresh': 0, 'min_periods': 2}]
        w = fixture(list(range(100)), checks, quality=255)
        w.select(keys=['10'])
        apply(w, 'offset', {'b':'1'})
        self.assertEqual(w.stale[9], 0)
        self.assertEqual(w.stale[10], 6)
        self.assertEqual(w.stale[11], 4)
        self.assertEqual(w.stale[12], 4)
        self.assertEqual(w.stale[13], 0)  # strict three-minute dependency boundary
        self.assertEqual(w.stale[15], 0)
        self.assertEqual(w.stale[16], 0)  # n=ceil(3min/1min)+3=6
        neighbour = w.qualityInfo[int(w.current_quality[11])]['mask']
        self.assertEqual((neighbour >> 2) & 3, 3)  # pointwise range unaffected
        apply(w, 'restore')
        self.assertEqual(w.values[10], 10)
        self.assertEqual(w.stale[11], 4)
        self.assertEqual(w.stale[10], 6)
        self.assertEqual(w.state()['modifiedCount'], 0)
        with self.assertRaises(ValueError): w.reset_workspace()
        w.reset_workspace(confirmed=True)
        np.testing.assert_equal(w.current_quality, w.quality)
        self.assertFalse(w.stale.any())
        self.assertEqual(w.provenance, [])
        self.assertEqual(w.selection_summary()['count'], 1)

    def test_decimal_source_precision_and_invalid_parameters(self):
        w = fixture([1], self.checks)
        # An exact transport token can exceed binary64 precision without being lost.
        w.release()
        w.configure({'constraints': self.checks, 'qualityMode':'bitmask', 'runnableSlots':[1]})
        batch = w.append('{"value":[{"id":9007199254740993,"phenomenonTime":"2025-01-01T00:00:00Z","result":1.234567890123456789,"resultQuality":15}]}')
        w.classify_quality([[code, 'pass', {'mask':int(token)}] for code, token in batch['qualityValues']])
        w.finalize(); w.select(all=True)
        apply(w, 'offset', {'b':'0.000000000000000001'})
        self.assertEqual(w.value_tokens[0], '1.234567890123456790')
        self.assertEqual(w.exact_row(0)['result'], '1.234567890123456789')
        for value in ['NaN', 'Infinity', True, 'bad', '1e999']:
            with self.assertRaises(ValueError): w.correction_preview('set', {'value': value})

    def test_decimal_exponent_alignment_does_not_round_away_small_corrections(self):
        w = fixture([10**30], self.checks)
        w.select(all=True)
        apply(w, 'offset', {'b': '1e-30'})
        self.assertEqual(w.value_tokens[0], str(10**30) + '.' + '0'*29 + '1')
        apply(w,'restore')
        apply(w,'calibrate',{'a':'1','b':'1e-30'})
        self.assertEqual(w.value_tokens[0], str(10**30) + '.' + '0'*29 + '1')

    def test_unknown_quality_does_not_prevent_human_correction_and_revalidation_repairs_flags(self):
        w = fixture([1,2,3], self.checks, quality=110)
        for info in w.qualityInfo.values(): info['mask'] = None
        w.select(keys=['1'])
        apply(w, 'set', {'value':'4'})
        self.assertEqual(w.values[1], 4)
        self.assertEqual(w.qualityTokens[int(w.current_quality[1])], '110')
        self.assertTrue(w.quality_pending[1])
        self.assertTrue(w.draft_rows([1])['1']['qualityPending'])
        w.begin_qc([1], 'selected'); finish(w)
        self.assertFalse(w.quality_pending[1])
        self.assertEqual(w.qualityInfo[int(w.current_quality[1])]['mask'] & 3, 2)

    def test_bounded_plot_keeps_original_draft_and_proposed_extrema(self):
        values = [10] * 5000
        values[2001] = 999
        w = fixture(values, self.checks)
        w.select(keys=['2001'])
        apply(w,'set',{'value':'-1000'})
        w.correction_preview('set',{'value':'2000'})
        view = w.series()
        self.assertLessEqual(len(view['points']),4700)
        self.assertIn(2001,[row[0] for row in view['observations']])
        self.assertEqual(view['preview']['2001'],2000)
        self.assertEqual(view['drafts']['2001']['resultToken'],'-1000')
        self.assertEqual(w.exact_row(2001)['result'],'999')
        self.assertEqual(w.values[2001],-1000)
        w.release()
        self.assertFalse(hasattr(w,'original_values'))

    def test_unsupported_window_invalidates_conservatively_and_qc_failure_keeps_values(self):
        checks = [*self.checks, {'type':'futureCheck'}]
        w = fixture([1,2,3], checks, quality=63)
        w.options['runnableSlots'] = [1]
        w.select(keys=['1'])
        summary,_=apply(w,'set',{'value':'4'})
        self.assertEqual(summary['conservativeSlots'],[2])
        self.assertEqual(w.stale.tolist(),[4,6,4])
        self.assertEqual(w.values.tolist(),[1,4,3])

if __name__ == '__main__': unittest.main()
