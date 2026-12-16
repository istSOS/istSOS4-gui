"""Step 3B science and atomicity using the pinned local engine; no benchmarks."""
import unittest
import math
from decimal import Decimal
from unittest.mock import patch
import numpy as np
import pandas as pd
from test_local_qc import fixture, finish, engine
from test_corrections import apply


class AdvancedCorrectionTests(unittest.TestCase):
    checks = [{'type': 'flagRange', 'min': 0, 'max': 100}]

    def test_drift_endpoints_and_segments_follow_the_current_draft_and_explicit_rows(self):
        w = fixture([10, None, 18, 30], self.checks, irregular=True)
        w.select(keys=['2'])
        apply(w, 'offset', {'b': '0.1234567890123456789'})
        w.select(keys=['0', '1', '2'])
        start, end = w.selection_summary()['interval']
        params = dict(start=start, end=end, initial='0', final='-2', model='quadratic', midpoint='1')
        result = w.drift_definition(params)
        self.assertEqual(result['targets'], 3)
        self.assertEqual(result['segments'], 1)  # Includes an explicitly selected missing value and irregular times.
        self.assertEqual(result['endpoints']['initial']['draft'], '10')
        self.assertEqual(result['endpoints']['final']['draft'], '18.1234567890123456789')
        self.assertEqual(result['endpoints']['final']['expected'], '16.1234567890123456789')
        self.assertEqual(result['difference'], '8.1234567890123456789')
        self.assertEqual(result['compensation'], '-8.1234567890123456789')
        w.select(keys=['0', '2'])
        result = w.drift_definition(dict(params, final=result['compensation']))
        self.assertEqual(result['segments'], 2)
        self.assertEqual(result['targets'], 2)
        self.assertEqual(Decimal(result['endpoints']['final']['expected']), Decimal(10))
        self.assertIsNone(w.correction)
        self.assertEqual(len(w.provenance), 1)

        stamp = lambda i: pd.Timestamp(int(w.times[i]), tz='UTC').isoformat()
        missing = w.drift_definition(dict(params, end=stamp(1)))
        self.assertEqual(missing['endpoints']['final']['status'], 'missing')
        self.assertNotIn('compensation', missing)
        self.assertEqual(w.drift_definition(dict(params, end='2025-01-01T00:02:15Z'))['endpoints']['final']['status'], 'absent')
        unselected = w.drift_definition(dict(params, end=stamp(3)))
        self.assertEqual(unselected['endpoints']['final'], {'status': 'available', 'draft': '30', 'targeted': False, 'expected': '30'})
        self.assertNotIn('compensation', unselected)

    def test_drift_preview_preserves_the_break_across_an_unsampled_unselected_row(self):
        values = [8, 12] * 100
        values[101] = 10
        w = fixture(values, self.checks)
        w.select(keys=[str(i) for i in range(200) if i != 101])
        start, end = w.selection_summary()['interval']
        params = dict(start=start, end=end, initial='1', final='1')
        self.assertEqual(w.drift_definition(params)['segments'], 2)
        w.correction_preview('drift', params)
        series = w.series(budget=100)
        self.assertNotIn('101', series['preview'])
        self.assertNotIn(101, [point[2] for point in series['points'] if len(point) == 3])
        self.assertEqual(set(series['previewRuns'].values()), {0, 1})
        self.assertEqual(series['previewRuns'].keys(), series['preview'].keys())
        np.testing.assert_equal(w.values, values)
        w.discard_correction()
        self.assertNotIn('previewRuns', w.series(budget=100))

    def test_drift_models_use_selected_elapsed_time_and_preview_is_read_only(self):
        w = fixture([10, 10, 10, None, 10, 10], self.checks, irregular=True)
        self.assertIsNone(w.selection_summary()['interval'])
        w.select(keys=['1'])
        start, end = w.selection_summary()['interval']
        self.assertEqual(start, end)
        params = dict(start=start, end=end, initial='1', final='5')
        self.assertEqual(w.drift_definition(params)['seconds'], '0')
        with self.assertRaises(ValueError):
            w.correction_preview('drift', params)

        w.select(keys=['0', '1', '3', '4'])
        start, end = w.selection_summary()['interval']
        self.assertEqual([start, end], [pd.Timestamp(int(w.times[i]), tz='UTC').isoformat() for i in [0, 4]])
        params.update(start=start, end=end)
        duration = int(w.times[4]) - int(w.times[0])
        ratio = (int(w.times[1]) - int(w.times[0])) / duration
        before = w.values.copy()
        for model, extra, delta in [
            ('linear', {}, 4 * ratio),
            ('exponential', {'curvature': '2'}, 4 * math.expm1(2 * ratio) / math.expm1(2)),
            ('quadratic', {'midpoint': '7'}, 4 * ratio + 16 * ratio * (1-ratio)),
        ]:
            with self.subTest(model=model):
                parameters = dict(params, model=model, **extra)
                definition = w.drift_definition(parameters)
                self.assertEqual(definition['targets'], 4)
                self.assertEqual(float(definition['seconds']), duration / 1e9)
                self.assertTrue(all(0 <= y <= 1 for y in definition['curve']))
                self.assertIsNone(w.correction)
                preview = w.correction_preview('drift', parameters)
                self.assertEqual(preview['affected'], 3)
                self.assertEqual(preview['reasons']['missing_or_invalid'], 1)
                series = w.series()['preview']
                self.assertEqual(set(series), {'0', '1', '4'})
                self.assertAlmostEqual(series['1'], 11 + delta)
                self.assertEqual([series['0'], series['4']], [11, 15])
                w.discard_correction()
                np.testing.assert_equal(w.values, before)
                self.assertFalse(w.provenance)
        # A manual end strictly before the selection end excludes that selected row.
        params['end'] = pd.Timestamp(int(w.times[3]), tz='UTC').isoformat()
        summary, _ = apply(w, 'drift', dict(params, model='quadratic', midpoint='7'))
        self.assertEqual(summary['reasons']['outside_interval'], 1)
        self.assertEqual(summary['affected'], 2)
        self.assertEqual(w.values[[2, 4, 5]].tolist(), [10, 10, 10])
        self.assertEqual(w.provenance[-1]['parameters']['midpoint'], '7')

    def test_drift_exponential_handles_extreme_curvature_and_rejects_bad_parameters(self):
        w = fixture([10, 10, 10], self.checks)
        w.select(all=True)
        start, end = w.selection_summary()['interval']
        params = dict(start=start, end=end, initial='0', final='1', model='exponential')
        for curvature, expected in [('0', 10.5), ('1e-300', 10.5), ('1e300', 10), ('-1e300', 11)]:
            w.correction_preview('drift', dict(params, curvature=curvature))
            self.assertAlmostEqual(w.correction.values[1], expected)
        for value in ['', 'NaN', 'Infinity']:
            self.assertIn('error', w.drift_definition(dict(params, curvature=value)))
            with self.assertRaises(ValueError):
                w.correction_preview('drift', dict(params, curvature=value))

    def test_interpolation_uses_time_and_handles_missing_disjoint_intervals(self):
        w = fixture([0, None, 20, 100, 40, None, 60], self.checks, irregular=True)
        w.select(keys=['1','3','5'])
        before = w.values.copy()
        summary = w.correction_preview('interpolate', {'max_gap_seconds':'300'})
        self.assertEqual(summary['affected'],3)
        np.testing.assert_equal(w.values,before)
        self.assertEqual(w.provenance,[])
        for i in (1,3,5):
            l,r=i-1,i+1
            expected=before[l]+(before[r]-before[l])*(int(w.times[i])-int(w.times[l]))/(int(w.times[r])-int(w.times[l]))
            self.assertAlmostEqual(w.correction.values[i],expected)
        w.discard_correction()
        apply(w,'interpolate',{'max_gap_seconds':'300'})
        np.testing.assert_equal(w.values[[0,2,4,6]],before[[0,2,4,6]])
        self.assertEqual(w.exact_row(1)['result'],'null')
        self.assertEqual(w.count,7)
        self.assertEqual(w.pending.tolist(),[0,2,0,2,0,2,0])
        self.assertIn('Interpolate',w.persistence_record(1)['commitMessage'])

    def test_no_extrapolation_max_gap_and_explicit_alternative_anchors(self):
        w=fixture([0,99,20,30,40],self.checks)
        w.select(keys=['0','1','4'])
        summary=w.correction_preview('interpolate',{'max_gap_seconds':'60'})
        self.assertEqual(summary['affected'],0)
        self.assertEqual(summary['reasons']['no_left_anchor'],2)
        self.assertEqual(summary['reasons']['no_right_anchor'],1)
        w.select(keys=['1'])
        self.assertEqual(w.correction_preview('interpolate',{'max_gap_seconds':'60'})['reasons']['gap_too_large'],1)
        pair={'left_time':pd.Timestamp(w.times[0],tz='UTC').isoformat(),'right_time':pd.Timestamp(w.times[3],tz='UTC').isoformat()}
        apply(w,'interpolate',{'max_gap_seconds':'300','anchors':[pair]})
        self.assertEqual(w.values[1],10)
        self.assertEqual(w.provenance[-1]['parameters']['anchors'][0]['right_key'],'3')
        with self.assertRaisesRegex(ValueError,'Explicit anchors'):
            w.correction_preview('interpolate',{'max_gap_seconds':'300','anchors':[dict(pair,left_time=pd.Timestamp(w.times[1],tz='UTC').isoformat())]})

    def test_default_anchors_ignore_qc_but_passed_only_excludes_pending(self):
        w=fixture([0,99,20,30,40],self.checks)
        code=int(w.current_quality[0]);w.qualityInfo[code]['automaticPassed']=True
        w.select(keys=['1']);w.pending[0]=2
        self.assertEqual(w.correction_preview('interpolate',{'max_gap_seconds':'300'})['affected'],1)
        self.assertEqual(w.correction_preview('interpolate',{'max_gap_seconds':'300','qc_passed_only':True})['reasons']['no_left_anchor'],1)
        w.pending[0]=0
        w.qualityInfo[code].update(failed=True,automaticPassed=False)
        self.assertEqual(w.correction_preview('interpolate',{})['affected'],1)
        self.assertEqual(w.correction_preview('interpolate',{'qc_passed_only':True})['reasons']['no_anchors'],1)
        w.qualityInfo[code].update(mask=None,rejected=True)
        self.assertEqual(w.correction_preview('interpolate',{})['affected'],1)

    def test_drift_elapsed_time_selected_only_with_exact_values_and_invalid_intervals(self):
        w=fixture([2,3,None,5,6],self.checks,irregular=True)
        w.select(keys=['0','1','2','3'])
        start,end=[pd.Timestamp(w.times[i],tz='UTC').isoformat() for i in (0,3)]
        summary,_=apply(w,'drift',{'start':start,'end':end,'initial':'1','final':'4'})
        self.assertEqual(summary['affected'],3)
        self.assertEqual(summary['reasons']['missing_or_invalid'],1)
        self.assertEqual(w.values[0],3);self.assertEqual(w.values[3],9);self.assertEqual(w.values[4],6)
        self.assertAlmostEqual(w.values[1],3+1+3*67/180)
        with self.assertRaises(ValueError):w.correction_preview('drift',{'start':start,'end':start,'initial':'0','final':'1'})
        summary=w.correction_preview('drift',{'start':end,'end':pd.Timestamp(w.times[4],tz='UTC').isoformat(),'initial':'0','final':'2'})
        self.assertEqual(summary['reasons']['outside_interval'],3)

    def test_missing_and_reject_are_distinct_and_reject_has_no_dependencies(self):
        checks=[*self.checks,{'type':'futureCheck'}]
        w=fixture([1,2,3],checks,quality=63);w.options['runnableSlots']=[1]
        w.select(keys=['1']);summary,_=apply(w,'reject')
        self.assertEqual(summary['revalidation'],0)
        self.assertEqual(w.values[1],2);self.assertFalse(w.pending.any())
        self.assertEqual(w.qualityInfo[int(w.current_quality[1])]['mask'],63 | (2<<6))
        self.assertEqual(w.correction_preview('reject',{})['affected'],0)
        apply(w,'missing');self.assertTrue(np.isnan(w.values[1]));self.assertEqual(w.value_tokens[1],'null')
        mask=w.qualityInfo[int(w.current_quality[1])]['mask'];self.assertEqual(mask & 3,0);self.assertEqual((mask>>6)&3,0)
        self.assertEqual(w.exact_row(1)['result'],'2')
        self.assertEqual([op['operation'] for op in w.persistence_record(1)['operations']],['missing'])

    def test_affected_only_runs_pending_pairs_and_merges_staged_checks(self):
        checks=[*self.checks,{'type':'flagConstants','window':'3min','thresh':0,'min_periods':2}]
        w=fixture(list(range(30)),checks,quality=255,history=6)
        w.select(keys=['10']);apply(w,'offset',{'b':'2'})
        self.assertEqual(w.revalidation_summary(),{'observations':3,'checks':4,'bySlot':{'1':1,'2':3}})
        expected=engine.preview([{'key':str(i),'ts':float(w.times[i]/1e6),'time':pd.Timestamp(w.times[i],tz='UTC').isoformat(),'result':float(w.values[i]),'resultQuality':int(w.qualityInfo[int(w.current_quality[i])]['mask']),'scope':'window' if w.window[i] else 'history'} for i in w.order],checks,[1,2],'PT1M',target_keys=['10','11','12'],include_affected=False,repair_unknown_quality=True)
        calls=[]
        w.begin_qc([1,2],'affected');w.job.batch_size=1
        real=w.job.execution.evaluate
        def record(slot, targets):
            calls.extend((slot,str(w.order[p])) for p in targets)
            return real(slot,targets)
        with patch.object(w.job.execution,'evaluate',side_effect=record):finish(w)
        self.assertEqual(calls,[(1,'10'),(2,'10'),(2,'11'),(2,'12')])
        self.assertFalse(w.pending.any());self.assertFalse(w.stale.any())
        self.assertEqual(w.revalidation_summary()['observations'],0)
        for row in expected['results']:
            self.assertEqual(w.qualityInfo[int(w.current_quality[int(row['key'])])]['mask'],row['resultQuality'])
        from provenance import operations_for
        self.assertEqual(len(operations_for(w,11)),2)
        # Revalidation restores automatic checks, but invalidated approval requires a new human decision.
        self.assertEqual(w.persistence_record(11)['draft']['resultQuality'],'63')
        self.assertEqual(w.persistence_record(11)['changedFields'],['resultQuality'])

    def test_selector_exclusions_unavailable_history_cancellation_and_reset(self):
        checks=[*self.checks,{'type':'flagConstants','window':'3min','thresh':0}]
        w=fixture([1,2,3,4,5,6],checks,quality=63)
        w.select(keys=['0']);apply(w,'offset',{'b':'1'})
        w.begin_qc([1],'affected');finish(w)
        self.assertEqual(w.pending.tolist(),[4,4,4,0,0,0])
        before=w.pending.copy(),w.current_quality.copy(),len(w.provenance)
        w.begin_qc([2],'affected');w.qc_step();w.abort_qc()
        np.testing.assert_equal(w.pending,before[0]);np.testing.assert_equal(w.current_quality,before[1]);self.assertEqual(len(w.provenance),before[2])
        w.begin_qc([2],'affected');finish(w)
        self.assertEqual(w.pending.tolist(),[4,4,4,0,0,0])
        self.assertEqual(w.stale.tolist(),[4,4,4,0,0,0])
        self.assertEqual(w.draft_rows([0])['0']['outcomes'][-1]['reason'],'Insufficient history')
        w.reset_workspace(confirmed=True);self.assertFalse(w.pending.any());self.assertFalse(w.provenance)

    def test_missing_stays_pending_and_failed_affected_qc_is_atomic(self):
        w=fixture([1,2,3],self.checks);w.select(keys=['1']);apply(w,'missing')
        w.begin_qc([1],'affected');finish(w)
        self.assertEqual(w.pending.tolist(),[0,2,0])
        self.assertEqual(w.stale.tolist(),[0,2,0])
        self.assertEqual(w.draft_rows([1])['1']['outcomes'][-1]['reason'],'No data')
        before=w.pending.copy(),w.current_quality.copy(),len(w.provenance)
        w.begin_qc([1],'affected')
        with patch.object(engine,'preview',side_effect=ValueError('injected failure')):
            with self.assertRaisesRegex(ValueError,'injected'):w.qc_step()
        w.abort_qc()
        np.testing.assert_equal(w.pending,before[0]);np.testing.assert_equal(w.current_quality,before[1]);self.assertEqual(len(w.provenance),before[2])

    def test_explicit_disjoint_anchors_and_fractional_precision(self):
        w=fixture([0,99,20,30,99,50],self.checks);w.select(keys=['1','4'])
        pairs=[{'left_time':pd.Timestamp(w.times[l],tz='UTC').isoformat(),'right_time':pd.Timestamp(w.times[r],tz='UTC').isoformat()} for l,r in [(0,2),(3,5)]]
        apply(w,'interpolate',{'max_gap_seconds':'120','anchors':pairs})
        self.assertEqual(w.values.tolist(),[0,10,20,30,40,50])
        w.select(keys=['1']);apply(w,'drift',{'start':pairs[0]['left_time'],'end':pairs[0]['right_time'],'initial':'0.000000000000000001','final':'0.000000000000000003'})
        self.assertEqual(Decimal(w.value_tokens[1]), Decimal('10.000000000000000002'))
        with self.assertRaisesRegex(ValueError,'overlap'):
            w.correction_preview('interpolate',{'max_gap_seconds':'120','anchors':[pairs[0],pairs[0]]})

    def test_advanced_preview_is_stale_after_selection_change(self):
        w=fixture([0,9,20],self.checks);w.select(keys=['1'])
        w.correction_preview('interpolate',{'max_gap_seconds':'300'});w.select(all=True)
        with self.assertRaisesRegex(ValueError,'Stale'):w.apply_correction()
        self.assertEqual(w.values.tolist(),[0,9,20]);self.assertFalse(w.provenance)

if __name__=='__main__':unittest.main()
