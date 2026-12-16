"""Reference ingestion, alignment and atomic correction regressions; no benchmarks."""
import json
import unittest
from decimal import Decimal
import numpy as np
import pandas as pd
from test_local_qc import fixture
from test_corrections import apply


def descriptor(id='1'):
    return {'id':id,'sourceId':'source','name':'Temperature '+id,
            'unit':{'symbol':'C','name':'Celsius','definition':'urn:C'},
            'observedProperty':{'id':'temperature','definition':'urn:temperature'}}


def workspace():
    w=fixture([1,2,3,4,5],[{'type':'flagRange','min':0,'max':10}])
    w.options['primary']=descriptor()
    w.select(keys=['1','2','3'])
    return w


def load(w, values, seconds=None, slot='ref1', id='2', flags=None):
    w.begin_reference(slot,descriptor(id))
    rows=[{'@iot.id':9007199254740993+i,'phenomenonTime':(pd.Timestamp('2025-01-01T00:00:00Z')+pd.Timedelta(seconds=seconds[i] if seconds else i*60)).isoformat(),
           'result':v,'resultQuality':flags[i] if flags else 15} for i,v in enumerate(values)]
    for page in (rows[i:i+5000] for i in range(0,len(rows),5000)):
        batch=w.reference_append(json.dumps({'value':page}))
        w.classify_quality([[code,'pass' if token=='15' else 'failed',{'mask':int(token),'automaticPassed':token=='15'}] for code,token in batch['qualityValues']],staged='reference')
    w.finish_reference()
    return w.references[slot]


class ReferenceTests(unittest.TestCase):
    def test_incremental_exact_immutable_identity_and_independent_disposal(self):
        w=workspace();r=load(w,[10,None,30,40,50]);original=w.values.copy()
        self.assertEqual(r.exact_row(0)['@iot.id'],'9007199254740993')
        self.assertEqual(r.exact_row(1)['result'],'null')
        self.assertFalse(r.values.flags.writeable)
        with self.assertRaises(ValueError):r.values[0]=0
        load(w,[2,3,4,5,6],slot='ref2',id='3')
        with self.assertRaises(ValueError):w.begin_reference('ref3',descriptor('4'))
        with self.assertRaises(ValueError):w.begin_reference('ref1',descriptor('4'))
        w.remove_reference('ref1');self.assertEqual(r.__dict__,{})
        self.assertEqual(len(w.reference_list()),1);np.testing.assert_equal(w.values,original)
        w.begin_reference('ref1',descriptor('4'));w.reference_append('{"value":[]}');w.abort_reference()
        self.assertIsNone(w.reference_loading);self.assertEqual(len(w.references),1)
        w.release();self.assertEqual(w.references,{})

    def test_compatibility_and_duplicate_stream_validation(self):
        w=workspace()
        for d in [descriptor('1'),dict(descriptor('2'),unit={'symbol':'F'}),dict(descriptor('2'),observedProperty={'definition':'urn:DO'}),dict(descriptor('2'),unit='C')]:
            with self.assertRaises(ValueError):w.begin_reference('ref1',d)
        load(w,[1,2,3,4,5])
        with self.assertRaises(ValueError):w.begin_reference('ref2',descriptor('2'))

    def test_alignment_time_units_tolerance_ties_duplicates_and_missing(self):
        w=workspace();r=load(w,[0,None,20,40,50],seconds=[0,60,120,240,240])
        v,reasons,_=r.align(w.times,'exact')
        self.assertEqual(v[:3],[Decimal(0),None,Decimal(20)])
        self.assertEqual(reasons,[None,'missing_reference',None,'no_exact_reference','ambiguous_reference'])
        with self.assertRaisesRegex(ValueError,'explicit'):r.align(w.times,'nearest')
        self.assertEqual(r.align(w.times,'nearest','29')[1][3],'reference_tolerance')
        self.assertEqual(r.align(w.times,'nearest','60')[1][3],'ambiguous_nearest')
        outside=np.array([w.times[0]-1,w.times[-1]+1])
        self.assertEqual(r.align(outside,'nearest','10000')[1],['outside_reference']*2)
        v,reason,_=r.align(w.times,'linear',max_gap='120')
        self.assertEqual(v[1],Decimal(10));self.assertIsNone(reason[1])
        self.assertEqual(r.align(w.times,'linear',max_gap='119.999999999')[1][1],'reference_gap')
        self.assertEqual(reason[3],'reference_anchors');self.assertEqual(reason[4],'ambiguous_reference')

    def test_qc_optional_and_exact_decimal_calibration(self):
        w=workspace();r=load(w,[10,20,30,40,50],flags=[15,11,15,15,15])
        self.assertEqual(r.align(w.times,'exact')[0][1],Decimal(20))
        self.assertEqual(r.align(w.times,'exact',passed_only=True)[1][1],'reference_qc')
        before=r.values.copy();quality=w.current_quality.copy()
        summary=w.correction_preview('reference_calibrate',{'references':['ref1'],'factor':'1.000000000000000000001','offset':'0.25'})
        self.assertEqual(summary['reference']['matched'],3)
        self.assertEqual(w.correction.tokens[1],'20.250000000000000000020')
        np.testing.assert_equal(w.values,[1,2,3,4,5]);np.testing.assert_equal(w.current_quality,quality)
        self.assertEqual(w.provenance,[])
        w.discard_correction();self.assertIsNone(w.correction)
        apply(w,'reference_replace',{'references':['ref1']})
        np.testing.assert_equal(w.values,[1,20,30,40,5]);np.testing.assert_equal(r.values,before)
        np.testing.assert_equal(w.original_values,[1,2,3,4,5])
        self.assertTrue(np.all(w.pending[[1,2,3]]))
        record=w.persistence_record(1)
        self.assertIn('source',record['commitMessage']);self.assertIn('/"2"',record['commitMessage']);self.assertEqual(record['idToken'],'9007199254740994')
        self.assertLessEqual(len(record['commitMessage'].encode('ascii')),120)
        w.reset_workspace(confirmed=True);self.assertEqual(w.provenance,[]);self.assertEqual(len(w.references),1)

    def test_mean_median_minimum_inputs_primary_default_and_stale_preview(self):
        w=workspace();load(w,[10,20,None,40,50]);load(w,[100,200,300,None,500],slot='ref2',id='3')
        parameters={'references':['ref1','ref2'],'min_inputs':2}
        summary=w.correction_preview('reference_mean',parameters)
        self.assertEqual(summary['affected'],1);self.assertEqual(w.correction.values[1],110)
        self.assertEqual(summary['reference']['unmatched'],2)
        self.assertFalse(summary['reference']['includePrimary'])
        parameters['include_primary']=True
        w.correction_preview('reference_median',parameters)
        self.assertEqual(w.correction.values[1],20);self.assertEqual(w.correction.values[2],151.5)
        w.remove_reference('ref1')
        with self.assertRaises(ValueError):w.apply_correction()
        self.assertEqual(w.provenance,[])

    def test_downsample_bounded_spikes_and_missing_gaps(self):
        w=workspace();values=[1]*10000;values[5000]=999;values[6000]=None
        r=load(w,values)
        plot=r.plot(budget=100)
        self.assertLessEqual(len(plot['points']),100)
        self.assertIn(999,[p[1] for p in plot['points']]);self.assertIn(None,[p[1] for p in plot['points']])
        exact=r.plot(start=float(r.times[4999]/1e6),end=float(r.times[5001]/1e6))
        self.assertEqual([p[1] for p in exact['points']],[1,999,1])

if __name__=='__main__':unittest.main()
