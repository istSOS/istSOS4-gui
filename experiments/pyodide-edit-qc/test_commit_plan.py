"""Effective component provenance, exact bulk projection and lossless export batches."""
import json
import unittest
import numpy as np
from test_review import fixture, review, classify
from test_corrections import apply
from test_local_qc import finish
from provenance import operations_for


def prepare(w):
    w.options['primary']={**w.options.get('primary', {}),'id':'1','sourceId':'source','name':'Temperature','thing':'Station'}
    w.options['temporalExtent']=['2025-01-01T00:00:00Z','2026-01-01T00:00:00Z']
    w.begin_commit_plan()
    while not w.commit_plan_step()['done']:pass
    return w.finish_commit_plan()


class CommitPlanTests(unittest.TestCase):
    def test_qc_only_two_changes_and_check_specific_effects(self):
        w=fixture([15]*10,values=[1]*10);w.values[[2,7]]=100
        # Scientific original values are irrelevant to this QC-only change; no correction action is implied.
        w.original_values=w.values.copy()
        w.begin_qc([1],'all');finish(w)
        self.assertEqual(w.provenance[0]['targets'].tolist(),[2,7])
        self.assertEqual(w.persistence_record(2)['operations'][0]['changedChecks'],[1])
        self.assertEqual(w.persistence_record(2)['commitMessage'],'QC Range')
        summary=prepare(w);self.assertEqual(summary['counts']['upload'],2)
        self.assertEqual(w.commit_groups()['rows'][0]['count'],2)
        clean=fixture([15]*10);clean.begin_qc([1],'all');finish(clean)
        self.assertEqual(clean.provenance,[]);self.assertEqual(prepare(clean)['counts']['upload'],0)

    def test_restored_value_and_quality_leave_only_new_human_review(self):
        w=fixture([15]*3,values=[1,9,3]);w.select(keys=['1'])
        apply(w,'interpolate');apply(w,'restore')
        w.begin_qc([1],'affected');finish(w)
        self.assertIsNone(w.persistence_record(1))
        review(w,'accepted')
        record=w.persistence_record(1)
        self.assertEqual(record['commitMessage'],'Human accepted')
        self.assertEqual([op['operation'] for op in operations_for(w,1)],['interpolate','restore','qc','human_review'])
        self.assertEqual(len(record['operations']),1)

    def test_sequential_affine_corrections_and_overwritten_human_state(self):
        w=fixture([15]);w.select(all=True)
        apply(w,'offset',{'b':'1'});apply(w,'offset',{'b':'2'})
        review(w,'accepted');review(w,'rejected')
        self.assertEqual(w.persistence_record(0)['commitMessage'],'Offset b=1; Offset b=2; Human rejected')
        self.assertEqual(len(operations_for(w,0)),4)
        self.assertEqual(prepare(w)['counts']['upload'],1)

    def test_groups_unique_counts_message_edits_and_exact_bounded_bulk(self):
        w=fixture([15,15,15]);w.select(keys=['0','1']);review(w,'accepted')
        w.select(keys=['2']);review(w,'rejected')
        summary=prepare(w)
        self.assertEqual(summary['counts']['upload'],3);self.assertEqual(summary['counts']['human'],3)
        groups=w.commit_groups()['rows'];self.assertEqual(sum(g['count'] for g in groups),3)
        ids=[]
        for group in groups:
            offset=0
            while True:
                page=w.bulk_page(group=group['id'],offset=offset,limit=1)
                body=json.loads(page['body']);self.assertEqual(len(body[0]['dataArray']),1)
                self.assertEqual(body[0]['components'],['@iot.id','resultQuality'])
                self.assertEqual(page['headers']['commit-message'],group['message'])
                ids.append(body[0]['dataArray'][0][0]);offset=page['nextOffset']
                if offset is None:break
        self.assertEqual(len(set(ids)),3);self.assertEqual(ids[0],9007199254740993)
        values=w.values.copy();flags=w.current_quality.copy();pending=w.pending.copy()
        w.edit_operation_message(0,'Validated by operator')
        np.testing.assert_equal(w.values,values);np.testing.assert_equal(w.current_quality,flags);np.testing.assert_equal(w.pending,pending)
        prepare(w);self.assertEqual(w.commit_groups()['rows'][0]['message'],'Validated by operator')
        for invalid in ['','bad\nmessage','é','x'*121]:
            with self.assertRaises(ValueError):w.edit_operation_message(0,invalid)

    def test_oversized_messages_preserved_and_flagged_not_truncated(self):
        w=fixture([15]);w.select(all=True)
        for i in range(5):
            w.correction_preview('offset',{'b':'1'},commit_message=str(i)+'x'*119)
            classify(w,w.correction_quality_values(),staged='correction');w.apply_correction()
        summary=prepare(w)
        self.assertEqual(summary['counts']['invalidMessages'],1)
        self.assertFalse(summary['readiness']['messages'])
        self.assertGreater(len(w.commit_groups()['rows'][0]['message']),512)
        with self.assertRaises(ValueError):w.bulk_page(group=0)

    def test_missing_unknown_ids_and_duplicate_ids_fail_readiness(self):
        w=fixture([15,15]);original=w.exact_row
        w.exact_row=lambda i: {**original(i),'@iot.id':'"duplicate"'}
        w.select(all=True);review(w,'accepted');summary=prepare(w)
        self.assertFalse(summary['readiness']['uniqueIdentifiers']);self.assertFalse(summary['readiness']['identifiers'])
        self.assertEqual(summary['counts']['upload'],1)
        self.assertEqual(w.commit_groups()['rows'][0]['count'],1)
        self.assertEqual(len(w.export_page(mode='modified')['rows']),1)
        with self.assertRaises(ValueError):w.bulk_page(group=0)

    def test_export_same_projection_precise_values_and_missing_cells(self):
        w=fixture([15,15,15]);w.select(keys=['0'])
        apply(w,'set',{'value':'1.123456789012345678901'})
        w.select(keys=['1']);apply(w,'missing')
        summary=prepare(w);self.assertEqual(summary['counts']['upload'],2)
        modified=w.export_page(mode='modified',limit=1)
        self.assertEqual(modified['rows'][0][1],'1.123456789012345678901')
        self.assertEqual(modified['rows'][0][4],'9007199254740993')
        self.assertEqual(modified['rows'][0][5],'1.123456789012345678901')
        second=w.export_page(mode='modified',cursor=modified['cursor'])
        self.assertEqual(second['rows'][0][1],'');self.assertEqual(second['rows'][0][5],'null')
        complete=w.export_page(mode='complete');self.assertEqual(len(complete['rows']),3)
        self.assertEqual(complete['rows'][2][3],'')
        self.assertEqual(complete['rows'][0][0],'2025-01-01T00:00:00+0000')
        self.assertIsInstance(complete['rows'][0][2],int)
        metadata=w.export_metadata(mode='complete');self.assertEqual(metadata['sheetName'],'Temperature')
        self.assertEqual(metadata['filename'],'Station_20250101000200+0000.xlsx')
        self.assertEqual(summary['counts']['invalidPayloads'],1)
        self.assertFalse(summary['readiness']['payload'])
        self.assertEqual(w.persistence_record(0)['draft']['result'],'1.123456789012345678901')

    def test_clearing_previous_human_approval_keeps_correction_message(self):
        w=fixture([63,15]);w.select(keys=['0']);apply(w,'offset',{'b':'1'})
        summary=prepare(w)
        self.assertEqual(summary['counts']['human'],1)
        self.assertEqual(summary['counts']['pending'],1)
        self.assertEqual(w.persistence_record(0)['operations'][0]['components'] & 64,64)
        self.assertEqual([row['message'] for row in w.commit_groups()['rows']],['Offset b=1'])

    def test_cancellation_staleness_and_reset_keep_authoritative_state(self):
        w=fixture([15]);w.select(all=True);review(w,'accepted');prepare(w)
        before=w.current_quality.copy(),list(w.provenance)
        w.begin_commit_plan();w.abort_commit_plan()
        np.testing.assert_equal(w.current_quality,before[0]);self.assertEqual(len(w.provenance),len(before[1]))
        w.edit_operation_message(0,'Reviewed')
        with self.assertRaises((AttributeError,ValueError)):w.commit_groups()
        w.reset_workspace(confirmed=True);self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_individual_changed_checks_and_pending_only_noop(self):
        from test_local_qc import fixture as qc_fixture
        checks=[{'type':'flagRange','min':0,'max':10},{'type':'flagNAN'}]
        w=qc_fixture([1,2],checks,quality=15)
        w.begin_qc([1,2],'all');finish(w)
        record=w.persistence_record(0)
        self.assertEqual(record['operations'][0]['changedChecks'],[2])
        self.assertEqual(record['commitMessage'],'QC Missing')
        clean=fixture([15]);clean.pending[:]=2;clean.stale[:]=2
        clean.begin_qc([1],'affected');finish(clean)
        self.assertEqual(clean.provenance,[]);self.assertIsNone(clean.persistence_record(0))
        self.assertEqual(int(clean.pending[0]),0);self.assertEqual(int(clean.stale[0]),0)

    def test_restored_numeric_value_keeps_only_remaining_quality_cause(self):
        w=fixture([15]);w.select(all=True);apply(w,'offset',{'b':'1'});apply(w,'restore')
        record=w.persistence_record(0)
        self.assertEqual(record['changedFields'],['resultQuality'])
        self.assertEqual(record['commitMessage'],'Offset b=1')
        summary=prepare(w)
        self.assertEqual(summary['counts']['numerical'],0);self.assertEqual(summary['counts']['automatic'],1)
        self.assertEqual(summary['counts']['pending'],1)

    def test_export_scans_bounded_primary_pages_even_for_sparse_changes(self):
        w=fixture([15]*10);w.select(keys=['9']);review(w,'accepted');prepare(w)
        first=w.export_page(mode='modified',limit=2)
        self.assertEqual(first['rows'],[]);self.assertEqual(first['cursor'],2);self.assertFalse(first['done'])
        rows=[];cursor=0
        while True:
            page=w.export_page(mode='modified',cursor=cursor,limit=2);rows.extend(page['rows']);cursor=page['cursor']
            if page['done']:break
        self.assertEqual(len(rows),1);self.assertEqual(rows[0][4],'9007199254741002')

    def test_operation_edits_resolve_combined_limits_without_changing_values(self):
        w=fixture([15]);w.select(all=True)
        for i in range(5):
            w.correction_preview('offset',{'b':'1'},commit_message=str(i)+'x'*119)
            classify(w,w.correction_quality_values(),staged='correction');w.apply_correction()
        self.assertEqual(prepare(w)['counts']['invalidMessages'],1)
        value=w.values.copy();quality=w.current_quality.copy()
        for i in range(5):w.edit_operation_message(i,'Adjustment '+str(i+1))
        self.assertEqual(prepare(w)['counts']['invalidMessages'],0)
        np.testing.assert_equal(w.values,value);np.testing.assert_equal(w.current_quality,quality)
        self.assertEqual(w.commit_groups()['rows'][0]['message'],'; '.join('Adjustment '+str(i+1) for i in range(5)))

if __name__=='__main__':unittest.main()
