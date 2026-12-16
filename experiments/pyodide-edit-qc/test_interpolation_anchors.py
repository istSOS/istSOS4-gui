"""Anchor policy, exact elapsed gap units and bounded preview regressions; no benchmarks."""
import json
import unittest
from decimal import Decimal
import numpy as np
import pandas as pd
from test_local_qc import Workspace
from test_corrections import apply


CHECKS=[{'type':'flagRange','min':0,'max':100}]

def workspace(values=None, flags=None):
    values=values if values is not None else [0,10,999,999,100,50,60,70]
    flags=flags if flags is not None else [15,3,11,11,3,3,3,15]
    w=Workspace();w.configure({'qualityMode':'bitmask','constraints':CHECKS,'runnableSlots':[1],'samplingFrequency':'PT10M'})
    rows=[{'@iot.id':9007199254740993+i,'phenomenonTime':(pd.Timestamp('2025-01-01T01:00:00+01:00')+pd.Timedelta(minutes=10*i)).isoformat(),'result':v,'resultQuality':q}
          for i,(v,q) in enumerate(zip(values,flags))]
    batch=w.append(json.dumps({'value':rows}))
    # Fixture classifications match the shared decoder; cross-language metadata has its own test.
    classes={15:('pass',True),3:('partial',False),11:('failed',False),47:('rejected',True),63:('accepted',True),110:('unknown',False)}
    w.classify_quality([[0,'none',{'mask':None,'automaticPassed':False}]])
    for code,token in batch['qualityValues']:
        mask=int(token);label,passed=classes[mask]
        w.classify_quality([[code,label,{'mask':None if mask==110 else mask,'automaticPassed':passed,'passed':label=='pass','failed':label=='failed','rejected':label=='rejected'}]])
    w.finalize();w.select(keys=['2','3'])
    return w


class InterpolationAnchorTests(unittest.TestCase):
    def test_reproduced_ten_minute_failure_now_uses_immediate_finite_neighbours(self):
        w=workspace();before=w.values.copy(),w.current_quality.copy(),w.pending.copy()
        result=w.correction_preview('interpolate',{'max_gap_seconds':'3600'})
        self.assertEqual(result['affected'],2)
        np.testing.assert_equal(w.correction.values[[2,3]],[40,70])
        info=result['interpolation'];self.assertEqual(info['maxGap']['duration']['hours'],1)
        item=info['intervals'][0];self.assertEqual(item['count'],2)
        self.assertEqual(item['left'],{'time':'2025-01-01T00:10:00+00:00','value':'10','quality':'partial','pending':True})
        self.assertEqual(item['right'],{'time':'2025-01-01T00:40:00+00:00','value':'100','quality':'partial','pending':True})
        self.assertEqual(Decimal(item['gap']['seconds']),1800)
        self.assertEqual(item['gap']['duration'],{'days':0,'hours':0,'minutes':30,'seconds':'0'})
        for actual,expected in zip((w.values,w.current_quality,w.pending),before):np.testing.assert_equal(actual,expected)
        self.assertEqual(w.provenance,[])
        strict=w.correction_preview('interpolate',{'max_gap_seconds':'3600','qc_passed_only':True})
        self.assertEqual(strict['reasons']['gap_too_large'],2)
        item=strict['interpolation']['intervals'][0]
        self.assertEqual(item['left']['time'],'2025-01-01T00:00:00+00:00')
        self.assertEqual(item['right']['time'],'2025-01-01T01:10:00+00:00')
        self.assertEqual(item['left']['quality'],'pass')
        self.assertEqual(Decimal(item['gap']['seconds']),4200)
        self.assertEqual(item['gap']['duration'],{'days':0,'hours':1,'minutes':10,'seconds':'0'})
        self.assertEqual(item['reason'],'gap_too_large')

    def test_optional_gap_and_exact_nanosecond_boundary(self):
        w=workspace()
        for gap in [None,'','  ']:
            r=w.correction_preview('interpolate',{'max_gap_seconds':gap,'qc_passed_only':True})
            self.assertEqual(r['affected'],2);self.assertIsNone(r['interpolation']['maxGap'])
            self.assertIsNone(r['parameters']['max_gap_seconds'])
            self.assertNotIn('None',r['commitMessage'])
        self.assertEqual(w.correction_preview('interpolate',{})['affected'],2)
        self.assertEqual(w.correction_preview('interpolate',{'max_gap_seconds':'1800'})['affected'],2)
        self.assertEqual(w.correction_preview('interpolate',{'max_gap_seconds':'1799.999999999'})['reasons']['gap_too_large'],2)
        for gap in [0,-1,False,'NaN','Infinity','1e99']:
            with self.subTest(gap=gap),self.assertRaises(ValueError):w.correction_preview('interpolate',{'max_gap_seconds':gap})
        with self.assertRaises(ValueError):w.correction_preview('interpolate',{'qc_passed_only':'true'})
        self.assertEqual(w.provenance,[])

    def test_manual_anchors_are_preserved_and_not_restricted_by_automatic_policy(self):
        w=workspace();pair={'left_time':'2025-01-01T01:10:00+01:00','right_time':'2025-01-01T01:40:00+01:00'}
        r=w.correction_preview('interpolate',{'anchors':[pair],'qc_passed_only':True})
        self.assertEqual(r['affected'],2);self.assertEqual(r['interpolation']['anchorMode'],'explicit')
        self.assertFalse(r['interpolation']['qcPassedOnly'])
        self.assertEqual(r['parameters']['anchors'][0]['left_key'],'1')
        self.assertEqual(r['interpolation']['intervals'][0]['left']['quality'],'partial')
        self.assertEqual(w.correction_preview('interpolate',{'anchors':[pair],'max_gap_seconds':1700})['reasons']['gap_too_large'],2)
        with self.assertRaisesRegex(ValueError,'Explicit anchors'):
            w.correction_preview('interpolate',{'anchors':[dict(pair,left_time='2025-01-01T00:20:00Z')]})

    def test_draft_precision_and_qc_invalidation_atomic_apply_cancel_and_provenance(self):
        w=workspace();w.select(keys=['1']);apply(w,'set',{'value':'10.123456789012345678901'})
        w.select(keys=['2']);r=w.correction_preview('interpolate',{})
        item=r['interpolation']['intervals'][0]
        self.assertEqual(item['left']['value'],'10.123456789012345678901')
        self.assertEqual(item['right']['value'],'999');self.assertEqual(item['right']['quality'],'failed')
        self.assertTrue(item['left']['pending'])
        self.assertEqual(Decimal(w.correction.tokens[2]),Decimal('504.5617283945061728394505'))
        w.discard_correction();self.assertEqual(w.values[2],999);self.assertEqual(len(w.provenance),1)
        r,_=apply(w,'interpolate')
        self.assertEqual(w.stale[2],2);self.assertEqual(w.pending[2],2)
        self.assertEqual(w.exact_row(2)['result'],'999')
        self.assertEqual(w.provenance[-1]['parameters']['qc_passed_only'],False)
        self.assertIsNone(w.provenance[-1]['parameters']['max_gap_seconds'])
        self.assertIn('nearest finite anchors',w.persistence_record(2)['commitMessage'])
        w.correction_preview('interpolate',{});w.select(keys=['3'])
        with self.assertRaisesRegex(ValueError,'Stale'):w.apply_correction()
        self.assertEqual(len(w.provenance),2)

    def test_no_extrapolation_missing_values_and_explicit_failure_reasons(self):
        w=workspace();w.select(keys=['0','7'])
        r=w.correction_preview('interpolate',{})
        self.assertEqual(r['affected'],0);self.assertEqual(r['reasons']['no_left_anchor'],1);self.assertEqual(r['reasons']['no_right_anchor'],1)
        self.assertIsNone(r['interpolation']['intervals'][0]['left'])
        w.select(all=True);r=w.correction_preview('interpolate',{})
        self.assertEqual(r['reasons']['no_anchors'],8)
        w=workspace([0,None,None,999,None,50,60,70],[15]*8);w.select(keys=['3'])
        item=w.correction_preview('interpolate',{})['interpolation']['intervals'][0]
        self.assertEqual(item['left']['value'],'0');self.assertEqual(item['right']['value'],'50')
        self.assertEqual(Decimal(item['gap']['seconds']),3000)
        self.assertEqual(w.count,8)

    def test_preview_details_are_bounded_and_quality_does_not_change_selection(self):
        w=workspace(list(range(63)),[15]*63);w.select(keys=[str(i) for i in range(1,62,2)])
        before=w.selected.copy();r=w.correction_preview('interpolate',{})
        self.assertEqual(len(r['interpolation']['intervals']),25)
        self.assertEqual(r['interpolation']['omittedObservations'],6)
        np.testing.assert_equal(w.selected,before)
        w=workspace([0,1,10,11,20],[47,15,11,3,63]);w.select(keys=['2','3'])
        r=w.correction_preview('interpolate',{'qc_passed_only':True})
        self.assertEqual(r['interpolation']['intervals'][0]['right']['quality'],'accepted')
        self.assertEqual(r['affected'],2)

if __name__=='__main__':unittest.main()
