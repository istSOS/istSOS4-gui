"""Human review scientific independence, atomicity, scope and provenance."""
import json
import unittest
import numpy as np
import pandas as pd
from test_local_qc import Workspace
from test_corrections import apply

CHECKS=[{'type':'flagRange','min':0,'max':10}]

def classify(w, pairs, staged=False):
    rows=[]
    for code,token in pairs:
        raw=json.loads(token)
        mask=raw if type(raw) is int and 0<=raw<64 and (raw>>2)&3!=1 and (raw>>4)&3!=1 else None
        human={0:'not_reviewed',2:'rejected',3:'accepted'}.get((mask>>4)&3,'unknown') if mask is not None else 'not_reviewed' if raw is None else 'unknown'
        automatic='unknown' if mask is None else 'missing' if not(mask&3) else 'pass' if ((mask>>2)&3)==3 else 'failed' if ((mask>>2)&3)==2 else 'partial'
        label=human if human in ('accepted','rejected') else automatic
        rows.append([code,label,{'mask':mask,'review':human,'accepted':human=='accepted','rejected':human=='rejected','not_reviewed':human=='not_reviewed',
                                  'automaticPassed':mask is not None and ((mask>>2)&3)==3,'automaticLabel':automatic,'automaticStaleLabel':'stale','staleLabel':label if human in ('accepted','rejected') else 'stale'}])
    w.classify_quality(rows,staged=staged)

def fixture(flags=None, values=None):
    flags=flags if flags is not None else [15,11,3,47,63,None,110]
    w=Workspace();w.configure({'constraints':CHECKS,'qualityMode':'bitmask','runnableSlots':[1],'samplingFrequency':'PT1M'})
    rows=[{'@iot.id':9007199254740993+i,'phenomenonTime':(pd.Timestamp('2025-01-01T00:00:00Z')+pd.Timedelta(minutes=i)).isoformat(),'result':values[i] if values is not None else i+1,'resultQuality':q} for i,q in enumerate(flags)]
    batch=w.append(json.dumps({'value':rows}));classify(w,[[0,'null'],*batch['qualityValues']]);w.finalize();return w

def review(w,state='accepted',scope='selected',**kwargs):
    p=w.correction_preview('human_review',{'state':state,'scope':scope,**kwargs})
    classify(w,w.correction_quality_values(),staged='correction')
    result=w.apply_correction()
    return p,result

class ReviewTests(unittest.TestCase):
    def test_selected_acceptance_does_not_change_science_and_warns_about_override(self):
        w=fixture();w.select(keys=['1','2','3'])
        values=w.values.copy();pending=w.pending.copy();original=w.current_quality.copy()
        p=w.correction_preview('human_review',{'state':'accepted'})
        self.assertEqual(p['review']['overrides'],2);self.assertGreater(p['review']['pending'],0)
        np.testing.assert_equal(w.current_quality,original);self.assertEqual(w.provenance,[])
        classify(w,w.correction_quality_values(),staged='correction');w.apply_correction()
        np.testing.assert_equal(w.values,values);np.testing.assert_equal(w.pending,pending)
        for i in [1,2,3]:
            mask=w.qualityInfo[int(w.current_quality[i])]['mask'];source=json.loads(w.exact_row(i)['resultQuality'])
            self.assertEqual(mask&15,source&15);self.assertEqual(mask>>4,3)
        self.assertEqual(w.provenance[-1]['message'],'Human accepted')
        self.assertEqual(w.persistence_record(1)['idToken'],'9007199254740994')
        self.assertEqual(w.overview()['reviewCounts']['accepted'],4)
        self.assertEqual(w.overview()['counts']['failed'],1)
        w.select(category='failed');self.assertEqual(np.flatnonzero(w.selected).tolist(),[1])
        w.select(category='pass');self.assertEqual(np.flatnonzero(w.selected).tolist(),[0,3,4])

    def test_reject_passed_reset_and_net_restoration(self):
        w=fixture([15,63]);w.select(keys=['0']);review(w,'rejected')
        self.assertEqual(w.qualityInfo[int(w.current_quality[0])]['mask'],47)
        review(w,'not_reviewed');self.assertIsNone(w.persistence_record(0))
        self.assertEqual(len(w.provenance),2)
        w.select(keys=['1']);review(w,'not_reviewed');self.assertEqual(w.qualityInfo[int(w.current_quality[1])]['mask'],15)
        w.reset_workspace(confirmed=True);self.assertEqual(w.provenance,[])
        np.testing.assert_equal(w.current_quality,w.quality)

    def test_bulk_preserves_rejections_skips_incomplete_pending_unknown_and_missing(self):
        w=fixture();w.select(keys=['1'])
        w.pending[0]=2
        selection=w.selected.copy()
        p=w.correction_preview('human_review',{'state':'accepted','scope':'automatic_passed'})
        self.assertEqual(p['affected'],0)
        self.assertEqual(p['reasons']['previously_rejected'],1)
        self.assertEqual(p['reasons']['pending_revalidation'],3)
        self.assertEqual(p['reasons']['automatic_not_passed'],1)
        self.assertEqual(p['reasons']['unknown_review_quality'],1)
        self.assertEqual(p['reasons']['unchanged'],1)
        np.testing.assert_equal(w.selected,selection);self.assertEqual(w.provenance,[])
        w.pending[0]=0;p,_=review(w,scope='automatic_passed')
        self.assertEqual(p['affected'],1);np.testing.assert_equal(w.selected,selection)
        self.assertEqual(w.qualityInfo[int(w.current_quality[3])]['mask'],47)

    def test_visible_scope_next_only_after_success_and_selection_independence(self):
        w=fixture([15]*10);w.select(keys=['8'])
        nav=w.navigate(duration=180000,overlap=60000)
        start,end=nav['range'];selection=w.selected.copy()
        p=w.correction_preview('human_review',{'state':'accepted','scope':'visible','start':start,'end':end,'advance':True})
        self.assertEqual(p['affected'],4);self.assertEqual(w.navigation['range'],[start,end])
        w.discard_correction();self.assertEqual(w.provenance,[]);self.assertEqual(w.navigation['range'],[start,end])
        p,result=review(w,scope='visible',start=start,end=end,advance=True)
        self.assertEqual(result['nextNavigation']['at'],start+120000)
        self.assertEqual(w.navigation['range'],[start,end]);w.navigate(**result['nextNavigation'])
        self.assertEqual(w.navigation['range'][0],start+120000)
        np.testing.assert_equal(w.selected,selection)
        self.assertEqual(w.provenance[-1]['message'],'Human accepted interval')

    def test_unknown_flags_are_not_destroyed_missing_null_initialization_and_stale_cancel(self):
        w=fixture();w.select(keys=['6']);p=w.correction_preview('human_review',{'state':'rejected'})
        self.assertEqual(p['affected'],0);self.assertEqual(p['reasons']['unknown_review_quality'],1)
        w.discard_correction();w.select(keys=['5']);review(w,'accepted')
        self.assertEqual(w.qualityInfo[int(w.current_quality[5])]['mask'],51)
        w.select(keys=['0']);w.correction_preview('human_review',{'state':'rejected'});w.select(keys=['1'])
        with self.assertRaisesRegex(ValueError,'Stale'):w.apply_correction()
        self.assertEqual(len(w.provenance),1)
        w.discard_correction();w.correction_preview('human_review',{'state':'accepted'})
        classify(w,w.correction_quality_values(),staged='correction')
        with self.assertRaises(ValueError):w.apply_correction(commit_message='bad\nmessage')
        self.assertEqual(len(w.provenance),1)

    def test_review_categories_selection_filter_navigation_and_isolated_rejection_band(self):
        w=fixture([15]*1000);w.select(keys=['500']);review(w,'rejected')
        series=w.series(budget=100)
        self.assertTrue(any(bucket[2].get('rejected')==1 for bucket in series['reviewBuckets']))
        self.assertTrue(all('rejected' not in bucket[2] for bucket in series['qualityBuckets']))
        total=w.overview()['reviewCounts'];self.assertEqual(total,{'not_reviewed':999,'rejected':1})
        w.select(category='review_rejected');self.assertEqual(np.flatnonzero(w.selected).tolist(),[500])
        self.assertEqual(w.active_filter,'all');self.assertEqual(len(w.page()['rows']),100)
        self.assertEqual(w.page()['indices'][0],500)
        result=w.navigate(mode='issues',category='rejected');self.assertEqual(result['focus'],'500')
        w.filter('not_reviewed',select_matches=False);self.assertEqual(w.state()['filteredCount'],999)

    def test_corrections_clear_prior_approval_but_review_preserves_pending(self):
        w=fixture([63,15,47]);w.select(keys=['0']);apply(w,'offset',{'b':'1'})
        self.assertEqual((w.qualityInfo[int(w.current_quality[0])]['mask']>>4)&3,0)
        pending=w.pending.copy();stale=w.stale.copy();review(w,'accepted')
        np.testing.assert_equal(w.pending,pending);np.testing.assert_equal(w.stale,stale)
        self.assertEqual(w.persistence_record(0)['operations'][-1]['operation'],'offset')
        self.assertEqual(w.provenance[-1]['operation'],'human_review')


class ReviewBoundaryTests(unittest.TestCase):
    def test_no_change_accept_next_can_advance_without_operation_or_revision(self):
        w=fixture([63]*10);nav=w.navigate(duration=180000)
        p,result=review(w,scope='visible',start=nav['range'][0],end=nav['range'][1],advance=True)
        self.assertEqual(p['affected'],0);self.assertEqual(result['revision'],0)
        self.assertEqual(w.provenance,[]);self.assertIsNotNone(result['nextNavigation'])
        self.assertIsNone(w.persistence_record(0))

    def test_original_review_unknown_missing_and_four_checks_do_not_destroy_lower_bits(self):
        w=fixture([63,47,15]);w.select(all=True)
        for count in [0,4]:
            w.options['constraints']=[{'type':'flagRange','min':0,'max':10}]*count
            mask=(1 << (2*(count+1)))-1
            w.qualityInfo[1]={'mask':mask,'automaticPassed':count>0,'review':'not_reviewed'}
            w.current_quality[:]=1
            p=w.correction_preview('human_review',{'state':'rejected','scope':'selected'})
            for i in w.correction.indices:
                updated=int(w.correction.quality_tokens[int(w.correction.quality[i])])
                self.assertEqual(updated&mask,mask);self.assertEqual(updated>>(2*(count+1)),2)
            w.discard_correction()

    def test_browse_and_table_context_changes_do_not_lose_review_and_references(self):
        from test_references import descriptor,load
        w=fixture([15]*10);w.options['primary']=descriptor();load(w,[1,2,3,4,5])
        w.select(keys=['1']);review(w,'accepted');source=w.references['ref1'].values.copy()
        quality=w.current_quality.copy();selection=w.selected.copy()
        for enabled in [True,False,True]:w.inspection_context(enabled=enabled)
        w.navigate(action='next',duration=180000)
        np.testing.assert_equal(w.current_quality,quality);np.testing.assert_equal(w.selected,selection)
        np.testing.assert_equal(w.references['ref1'].values,source)

    def test_visible_review_rejects_stale_viewport_before_any_provenance_update(self):
        w=fixture([15]*10);nav=w.navigate(duration=180000)
        p=w.correction_preview('human_review',{'state':'accepted','scope':'visible','start':nav['range'][0],'end':nav['range'][1]})
        self.assertEqual(p['review']['interval'][0],'2025-01-01T00:00:00+00:00')
        classify(w,w.correction_quality_values(),staged='correction')
        w.navigate(action='next',duration=180000)
        with self.assertRaisesRegex(ValueError,'Stale'):w.apply_correction()
        np.testing.assert_equal(w.current_quality,w.quality);self.assertEqual(w.provenance,[])

    def test_missing_values_can_be_explicitly_reviewed_without_changing_data_state(self):
        w=fixture([15],values=[None]);w.select(all=True)
        p,_=review(w,'accepted')
        self.assertEqual(p['review']['overrides'],1)
        self.assertTrue(np.isnan(w.values[0]))
        self.assertEqual(w.qualityInfo[int(w.current_quality[0])]['mask'] & 15,15)

    def test_context_dependency_invalidates_approval_but_preserves_rejection(self):
        from test_local_qc import fixture as qc_fixture
        checks=[*CHECKS,{'type':'flagConstants','window':'3min','thresh':0,'min_periods':2}]
        w=qc_fixture(list(range(20)),checks,quality=255)
        # An independently rejected neighbour must stay rejected when only its automatic context changes.
        w.qualityCodes['191']=2;w.qualityTokens[2]='191';w.qualityInfo[2]={'mask':191};w.qualityClasses[2]='rejected'
        w.current_quality[11]=2
        w.select(keys=['10']);apply(w,'offset',{'b':'1'})
        self.assertEqual(w.qualityInfo[int(w.current_quality[11])]['mask']>>6,2)
        self.assertEqual(w.qualityInfo[int(w.current_quality[12])]['mask']>>6,0)
        self.assertEqual(w.persistence_record(12)['operations'][0]['effect'],'dependency')

class ReviewQcTests(unittest.TestCase):
    def test_successful_automatic_qc_keeps_explicit_review_independent(self):
        from test_local_qc import finish
        w=fixture([11]);w.select(all=True);review(w,'accepted')
        self.assertEqual(w.qualityInfo[int(w.current_quality[0])]['mask'],59)
        w.begin_qc([1],'all');finish(w)
        mask=w.qualityInfo[int(w.current_quality[0])]['mask']
        self.assertEqual(mask>>4,3);self.assertEqual(mask&15,15)
        self.assertEqual(w.values[0],1)
        self.assertEqual([op['operation'] for op in w.persistence_record(0)['operations']],['human_review','qc'])

class AllExceptNoDataTests(unittest.TestCase):
    def test_full_dataset_accepts_failed_pending_and_rejected_but_not_no_data(self):
        w=fixture([15,11,3,47,None,12,110,15],values=[1,2,3,4,5,6,7,None])
        w.select(keys=['7']);w.navigate(duration=60000)
        selection=w.selected.copy();pending=w.pending.copy();values=w.values.copy()
        p=w.correction_preview('human_review',{'state':'accepted','scope':'all_non_missing'})
        self.assertEqual(p['affected'],5);self.assertEqual(p['review']['overrides'],4)
        self.assertEqual(p['reasons'],{'missing_or_invalid':2,'unknown_review_quality':1})
        self.assertEqual(w.provenance,[]);np.testing.assert_equal(w.current_quality,w.quality)
        classify(w,w.correction_quality_values(),staged='correction');w.apply_correction()
        np.testing.assert_equal(w.selected,selection);np.testing.assert_equal(w.pending,pending);np.testing.assert_equal(w.values,values)
        for i in range(5):self.assertEqual(w.qualityInfo[int(w.current_quality[i])]['mask']>>4,3)
        for i in [5,6,7]:self.assertIsNone(w.persistence_record(i))
        self.assertEqual(w.provenance[-1]['message'],'Human accepted all except no data')

if __name__=='__main__':unittest.main()
