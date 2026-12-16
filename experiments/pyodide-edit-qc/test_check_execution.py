"""Exact endpoint equivalence, including cases unsafe for native whole-series flags."""
import unittest
from unittest.mock import patch
import numpy as np
import pandas as pd
from test_local_qc import fixture, finish, reference, engine
from test_corrections import apply
import local_checks


class CheckExecutionTests(unittest.TestCase):
    def assert_equivalent(self, w, checks, slots, scope='all'):
        if scope == 'all':
            expected = reference(w,checks,slots)['results']
        else:
            rows=[{'key':str(i),'ts':float(w.times[i]/1e6),'time':pd.Timestamp(w.times[i],tz='UTC').isoformat(),
                   'result':float(w.values[i]) if np.isfinite(w.values[i]) else None,
                   'resultQuality':int(w.qualityInfo[int(w.current_quality[i])]['mask']),
                   'scope':'window' if w.window[i] else 'history'} for i in w.order]
            expected=engine.preview(rows,checks,slots,'PT1M',target_keys=[str(i) for i in np.flatnonzero(w.selected & w.window)],include_affected=False,repair_unknown_quality=True)['results']
        raw=bytes(w.raw)
        w.begin_qc(slots,scope)
        w.job.batch_size=17
        finish(w)
        for row in expected:
            i=int(row['key'])
            self.assertEqual(int(w.qualityTokens[int(w.current_quality[i])]),row['resultQuality'],(i,checks))
            self.assertEqual(w.draft_rows([i])[str(i)]['outcomes'],row['outcomes'],(i,checks))
        self.assertEqual(bytes(w.raw),raw)

    def test_pointwise_native_once_no_historical_context_and_no_data_semantics(self):
        for check in [{'type':'flagRange','min':0,'max':10},{'type':'flagNAN'}]:
            with self.subTest(check=check):
                values=[None,-999,-1,0,10,11]+[5]*75
                w=fixture(values,[check],history=3,irregular=True)
                real=local_checks.run;calls=[]
                def record(c,t,v):
                    calls.append((len(t),len(v)))
                    return real(c,t,v)
                with patch.object(local_checks,'run',side_effect=record), patch.object(engine,'newest_bad',side_effect=AssertionError('historical buffers on pointwise path')):
                    w.begin_qc([1],'all');w.job.batch_size=17;finish(w)
                self.assertEqual(calls,[(78,78)])
                masks=[int(w.qualityTokens[int(code)]) for code in w.current_quality]
                self.assertEqual((masks[3]>>2)&3,3)
                w=fixture(values,[check],history=3,irregular=True)
                self.assert_equivalent(w,[check],[1])
                self.assert_equivalent(fixture([None,-999]*15,[check]),[check],[1])

    def test_constants_exact_rolling_endpoints_across_gaps_windows_and_min_periods(self):
        values=[5.]*120
        values[25:50]=[5+i*.01 for i in range(25)]
        values[65:75]=[None]*10
        values[90],values[105]=-999,25
        for irregular in [False,True]:
            for window in ['3min','7min']:
                for minimum in [1,2,5]:
                    check={'type':'flagConstants','window':window,'thresh':.02,'min_periods':minimum}
                    with self.subTest(irregular=irregular,check=check):
                        w=fixture(values,[check],history=8,irregular=irregular)
                        self.assert_equivalent(w,[check],[1])

        check={'type':'flagConstants','window':'1min','thresh':0,'min_periods':None}
        self.assert_equivalent(fixture([5.]*40,[check]),[check],[1])

    def test_variance_exact_endpoints_and_nan_allowances(self):
        values=[5.]*100;values[30:40]=list(range(10));values[65]=None;values[67]=None
        for options in [{},{'maxna':0},{'maxna':2,'maxna_group':1}]:
            check={'type':'flagByVariance','window':'5min','thresh':.01,**options}
            for history in [0,9]:
                with self.subTest(options=options,history=history):self.assert_equivalent(fixture(values,[check],history=history),[check],[1])

    def test_individual_windows_dense_irregular_timestamps_and_sparse_selection(self):
        checks=[{'type':'flagRange','min':0,'max':10}, {'type':'flagConstants','window':'3min','thresh':0,'min_periods':2},
                {'type':'flagConstants','window':'11min','thresh':.2,'min_periods':3}]
        w=fixture([5.]*120,checks,quality=255,history=12)
        # Dense bursts can have enough values but insufficient elapsed history.
        steps=np.resize([10,10,10,60,120],w.count)
        w.times[:]=pd.Timestamp('2025',tz='UTC').value+np.cumsum(steps)*10**9;w.index=w.times[w.order]
        w.select(keys=['15','18','55','80','118'])
        self.assert_equivalent(w,checks,[1,2,3],scope='selected')
        self.assertFalse(w.has_draft[20]);self.assertFalse(w.has_draft[:12].any())

    def test_buffer_sensitive_configurations_keep_historical_path(self):
        for check in [
            {'type':'flagZScore','window':'3min','thresh':1.5,'center':False,'method':'standard','min_periods':2},
            {'type':'flagZScore','window':'3min','thresh':1.5,'center':False,'method':'modified','min_periods':2},
            {'type':'flagZScore','thresh':2,'center':False,'method':'standard'},
            {'type':'flagJumps','window':'3min','thresh':3,'min_periods':1},
            {'type':'flagByVariance','window':'3min','thresh':.01},
        ]:
            values=[5+np.sin(i/3) for i in range(90)];values[30:40]=[5]*10;values[70]=None
            with self.subTest(check=check):self.assert_equivalent(fixture(values,[check],irregular=True),[check],[1])

    def test_standard_zscore_cutoff_requires_safe_fallback(self):
        rng=np.random.default_rng(7)
        values=rng.normal(5,2,110)
        w=fixture(values.tolist(),[{'type':'flagRange','min':0,'max':10}])
        series=pd.Series(values,index=pd.DatetimeIndex(w.index))
        score=((series-series.rolling('3min',min_periods=2).mean())/series.rolling('3min',min_periods=2).std()).abs()
        check={'type':'flagZScore','window':'3min','thresh':float(score.iloc[20]),'center':False,'method':'standard','min_periods':2}
        import historical
        times=w.index.astype('datetime64[ns]')
        self.assertFalse(historical.run(check,times,values)[20])
        self.assertTrue(historical.run(check,times[15:21],values[15:21])[-1])
        self.assert_equivalent(fixture(values.tolist(),[check]),[check],[1])

    def test_temporal_fast_path_does_not_run_historical_sample_checks(self):
        for kind in ['flagConstants','flagByVariance']:
            check={'type':kind,'window':'3min','thresh':.01}
            w=fixture([5.]*100,[check],history=9)
            with patch.object(engine,'newest_bad',side_effect=AssertionError('runtime equivalence sampling')):
                w.begin_qc([1],'all');w.job.batch_size=17;finish(w)
            self.assertTrue(w.pending[w.window].sum()==0)

    def test_missing_and_unknown_flag_repair_are_atomic_and_keep_provenance(self):
        w=fixture([1,None,20,4],[{'type':'flagRange','min':0,'max':10}],quality=110)
        for info in w.qualityInfo.values():info['mask']=None
        w.select(keys=['0']);apply(w,'offset',{'b':'1'})
        w.begin_qc([1],'all');w.job.batch_size=1;w.qc_step();w.abort_qc()
        self.assertEqual(len(w.provenance),1)
        w.begin_qc([1],'all');finish(w)
        self.assertEqual(len(w.provenance),2)
        self.assertEqual((int(w.qualityTokens[int(w.current_quality[2])])>>2)&3,2)
        self.assertTrue(w.pending[1])
        self.assertTrue(w.persistence_record(0)['commitMessage'])

if __name__=='__main__':unittest.main()
