"""Observation-level versioning preparation; no persistence or benchmark calls."""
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
from provenance import operations_for, token_equal, stage_operation, default_message

CHECKS = [{'type':'flagRange', 'min':0, 'max':10}]


def correct(w, kind, parameters=None, commit_message=None):
    summary = w.correction_preview(kind, parameters or {})
    w.classify_quality([[code,'unknown',{'mask':int(token)}] for code,token in w.correction_quality_values()], staged='correction')
    result = w.apply_correction(commit_message=commit_message)
    return summary, result


class ProvenanceTests(unittest.TestCase):
    def test_bulk_operation_shares_one_message_and_compact_exact_identity_associations(self):
        w=fixture(list(range(300)),CHECKS,quality=63)
        w.select(all=True)
        summary,_=correct(w,'offset',{'b':'2.25'},'  Maintenance correction: offset +2.25  ')
        self.assertIn('2.25',summary['commitMessage'])
        self.assertEqual(len(w.provenance),1)
        op=w.provenance[0]
        self.assertEqual(op['message'],'Maintenance correction: offset +2.25')
        self.assertEqual(op['count'],300)
        self.assertEqual(op['targets'].dtype,np.dtype('uint32'))
        self.assertEqual(op['previous'].dtype,np.dtype('int32'))
        self.assertIs(op['targets'],op['directTargets'])
        self.assertTrue(np.all(w.operation_heads==0))
        page=w.persistence_page(limit=25)
        self.assertEqual(len(page['rows']),25)
        row=page['rows'][0]
        self.assertEqual(row['idToken'],'9007199254740993')
        self.assertEqual(row['original']['result'],'0')
        self.assertEqual(row['draft']['result'],'2.25')
        self.assertEqual(row['commitMessage'],op['message'])
        self.assertEqual(row['operations'][0]['effect'],'direct')
        self.assertEqual(w.persistence_page(cursor=page['nextCursor'],limit=25,revision=page['revision'])['rows'][0]['index'],25)
        w.select(keys=['0']);correct(w,'offset',{'b':'1'})
        with self.assertRaisesRegex(ValueError,'Workspace changed'):w.persistence_page(revision=page['revision'])
        with self.assertRaises(ValueError):w.persistence_page(limit=201)

    def test_annual_sized_association_indices_share_one_bulk_message_without_truncation(self):
        from types import SimpleNamespace
        size=525600
        w=SimpleNamespace(count=size,window=np.ones(size,dtype='bool'),provenance=[],operation_heads=np.full(size,-1,dtype='int32'))
        prepared=stage_operation(w,np.arange(size),'offset',{'b':'1'},'One annual bulk correction',1)
        w.provenance,w.operation_heads=prepared['provenance'],prepared['operation_heads']
        self.assertEqual(len(w.provenance),1)
        self.assertEqual(int(w.provenance[0]['targets'][-1]),525599)
        self.assertEqual(w.provenance[0]['count'],size)
        self.assertEqual(operations_for(w,525599)[0]['message'],'One annual bulk correction')

    def test_sequential_correction_and_qc_messages_preserve_operation_order(self):
        w=fixture([5],CHECKS,quality=15);w.select(all=True)
        correct(w,'offset',{'b':'1'},'First adjustment')
        correct(w,'calibrate',{'a':'1','b':'0.5'},'Second adjustment')
        w.begin_qc([1],'selected',commit_message='Revalidate range after maintenance');finish(w)
        row=w.persistence_record(0)
        self.assertEqual(row['commitMessage'],'First adjustment; Second adjustment')
        self.assertEqual([op['operation'] for op in row['operations']],['offset','calibrate'])
        self.assertEqual(row['draft']['result'],'6.5')
        self.assertEqual(row['original']['resultQuality'],'15')
        self.assertEqual(w.persistence_record(0)['commitMessage'],row['commitMessage'])
        # A read projection cannot mutate the stored operation parameters.
        row['operations'][0]['parameters']['b']='bad'
        self.assertEqual(w.provenance[0]['parameters']['b'],'1')

    def test_dependency_invalidation_and_revalidation_are_associated_with_neighbours(self):
        checks=[*CHECKS,{'type':'flagConstants','window':'3min','thresh':0,'min_periods':2}]
        w=fixture([5]*50,checks,quality=255)
        w.select(keys=['10']);correct(w,'offset',{'b':'1'},'Sensor correction A')
        w.select(keys=['11']);correct(w,'offset',{'b':'2'},'Sensor correction B')
        before=w.persistence_record(12)
        self.assertEqual(before['changedFields'],['resultQuality'])
        self.assertEqual([op['effect'] for op in before['operations']],['dependency'])
        self.assertEqual(before['commitMessage'],'Sensor correction A')
        self.assertFalse(len(operations_for(w,9)))
        w.select(keys=['12']);w.begin_qc([2],'selected',commit_message='Revalidate neighbouring history');finish(w)
        self.assertEqual([op['operation'] for op in operations_for(w,12)],['offset','qc'])
        self.assertEqual(operations_for(w,12)[-1]['effect'],'direct')
        # If successful revalidation exactly restores the source flags, no PATCH is needed.
        if w.current_quality[12]==w.quality[12]:self.assertIsNone(w.persistence_record(12))

    def test_qc_only_modifications_have_default_messages_and_no_value_change(self):
        w=fixture([1,2],CHECKS,quality=3)
        expected=w.operation_message('qc',slots=[1],scope='all')['message']
        self.assertIn('flagRange',expected);self.assertIn('max=10',expected)
        w.begin_qc([1],'all');finish(w)
        self.assertEqual(len(w.provenance),1)
        row=w.persistence_record(0)
        self.assertEqual(row['changedFields'],['resultQuality'])
        self.assertEqual(row['original']['result'],row['draft']['result'])
        self.assertEqual(row['commitMessage'],'QC Range')
        unchanged=fixture([1],CHECKS,quality=15)
        unchanged.begin_qc([1],'all');finish(unchanged)
        self.assertEqual(unchanged.provenance,[])
        self.assertEqual(unchanged.persistence_page()['rows'],[])

    def test_preview_discard_stale_invalid_message_and_failure_do_not_publish_provenance(self):
        w=fixture([1,2],CHECKS);w.select(keys=['0'])
        w.correction_preview('set',{'value':'3'})
        self.assertEqual(w.provenance,[]);self.assertTrue(np.all(w.operation_heads==-1))
        w.discard_correction();self.assertEqual(w.provenance,[])
        for invalid in ['', '  ', 'first\nsecond','bad\x00message',None,42]:
            if invalid is None:continue  # Omission requests the generated default; explicit empty is invalid.
            w.correction_preview('set',{'value':'3'})
            with self.assertRaises(ValueError):w.apply_correction(commit_message=invalid)
            self.assertEqual(w.provenance,[]);self.assertEqual(w.values[0],1)
        w.correction_preview('set',{'value':'3'});w.select(keys=['1'])
        with self.assertRaisesRegex(ValueError,'Stale'):w.apply_correction()
        self.assertEqual(w.provenance,[])
        w.correction_preview('set',{'value':'3'})
        w.classify_quality([[code,'unknown',{'mask':int(token)}] for code,token in w.correction_quality_values()],staged='correction')
        with patch.object(Workspace,'state',side_effect=ValueError('injected')):
            with self.assertRaisesRegex(ValueError,'injected'):w.apply_correction()
        self.assertEqual(w.provenance,[]);self.assertTrue(np.all(w.operation_heads==-1))

    def test_failed_cancelled_qc_and_failed_publication_leave_no_operation_records(self):
        for invalid in ['', ' ', 'two\r\nlines']:
            w=fixture([1,2],CHECKS,quality=3)
            with self.assertRaises(ValueError):w.begin_qc([1],'all',commit_message=invalid)
            self.assertIsNone(w.job);self.assertEqual(w.provenance,[])
        w=fixture([1,2],CHECKS,quality=3)
        w.begin_qc([1],'all');w.qc_step();w.abort_qc()
        self.assertEqual(w.provenance,[]);self.assertTrue(np.all(w.operation_heads==-1))
        w.begin_qc([1],'all')
        while not w.job.progress()['done']:w.qc_step()
        w.classify_quality([[code,'unknown',{'mask':int(token)}] for code,token in w.qc_quality_values()],staged=True)
        with patch.object(Workspace,'state',side_effect=ValueError('injected')):
            with self.assertRaisesRegex(ValueError,'injected'):w.commit_qc()
        self.assertEqual(w.provenance,[]);self.assertTrue(np.all(w.operation_heads==-1))
        w.abort_qc()
        with patch('engine.preview',side_effect=ValueError('scientific failure')):
            w.begin_qc([1],'all')
            with self.assertRaises(ValueError):w.qc_step()
        self.assertEqual(w.provenance,[])

        # Existing committed history and its links also survive cancellation/failure.
        w=fixture([1,2],CHECKS,quality=3);w.select(keys=['0']);correct(w,'offset',{'b':'1'},'Existing correction')
        registry,heads=w.provenance,w.operation_heads
        values=w.values.copy()
        w.begin_qc([1],'all');w.qc_step();w.abort_qc()
        self.assertIs(w.provenance,registry);self.assertIs(w.operation_heads,heads)
        w.begin_qc([1],'all')
        while not w.job.progress()['done']:w.qc_step()
        w.classify_quality([[code,'unknown',{'mask':int(token)}] for code,token in w.qc_quality_values()],staged=True)
        with patch.object(Workspace,'state',side_effect=ValueError('injected')):
            with self.assertRaises(ValueError):w.commit_qc()
        self.assertIs(w.provenance,registry);self.assertIs(w.operation_heads,heads)
        np.testing.assert_equal(w.values,values)
        w.abort_qc()

    def test_restore_reset_and_numerically_identical_results_do_not_plan_unnecessary_patches(self):
        w=fixture([1],CHECKS,quality=3);w.select(all=True)
        correct(w,'offset',{'b':'1'});correct(w,'restore')
        self.assertEqual(len(operations_for(w,0)),2)
        self.assertIsNone(w.persistence_record(0))
        self.assertEqual(w.persistence_page()['rows'],[])
        correct(w,'set',{'value':'9'});w.reset_workspace(confirmed=True)
        self.assertEqual(w.provenance,[]);self.assertTrue(np.all(w.operation_heads==-1))
        self.assertEqual(w.persistence_page()['rows'],[])
        w=fixture([1],CHECKS,quality=15);w.select(all=True)
        correct(w,'offset',{'b':'1'});correct(w,'restore')
        self.assertEqual(w.persistence_record(0)['changedFields'],['resultQuality'])
        w=fixture([1],CHECKS,quality=2);w.select(all=True)
        correct(w,'offset',{'b':'0.1'});correct(w,'offset',{'b':'-0.1'})
        self.assertEqual(w.value_tokens[0],'1.0')
        self.assertIsNone(w.persistence_record(0))

    def test_json_equality_is_exact_type_sensitive_and_not_binary64_based(self):
        self.assertTrue(token_equal('1','1.000'))
        self.assertFalse(token_equal('1','true'))
        self.assertFalse(token_equal('"15"','15'))
        self.assertTrue(token_equal('{"a":[1.00,true]}','{"a":[1,true]}'))
        self.assertFalse(token_equal('1.234567890123456789','1.234567890123456790'))
        self.assertFalse(token_equal('9007199254740993','9007199254740992'))

    def test_operation_byte_ascii_boundaries_and_rejection_are_atomic(self):
        from provenance import message
        self.assertEqual(message('x'*120),'x'*120)
        w=fixture([1],CHECKS);w.select(all=True)
        for invalid in ['x'*121,'line\n','\tline','café','snowman \u2603','bad\x7f', 'line\r']:
            with self.assertRaises(ValueError):message(invalid)
            w.correction_preview('set',{'value':'3'})
            with self.assertRaises(ValueError):w.apply_correction(commit_message=invalid)
            self.assertEqual(w.provenance,[])
            self.assertEqual(w.values[0],1)
        self.assertEqual(w.correction_preview('offset',{'b':'1'})['commitMessage'],'Offset b=1')

    def test_combined_limits_flag_records_without_truncating_or_dropping_operations(self):
        from provenance import combined_status
        w=fixture([1],CHECKS);w.select(all=True)
        for index in range(5):correct(w,'offset',{'b':'1'},str(index)*120)
        record=w.persistence_record(0)
        expected='; '.join(str(index)*120 for index in range(5))
        self.assertEqual(record['commitMessage'],expected)
        self.assertEqual(record['commitMessageStatus']['bytes'],608)
        self.assertEqual(record['commitMessageStatus']['limitBytes'],512)
        self.assertTrue(record['commitMessageStatus']['overRecommended'])
        self.assertFalse(record['persistenceReady'])
        self.assertIn('combined_message_limit',record['commitMessageStatus']['issues'])
        self.assertEqual(len(record['operations']),5)
        self.assertEqual(len(w.provenance),5)
        self.assertEqual([op['message'] for op in w.provenance],[str(i)*120 for i in range(5)])
        w.options['commitMessageCombinedLimit']=700
        updated=w.persistence_record(0)
        self.assertNotIn('combined_message_limit',updated['commitMessageStatus']['issues'])
        self.assertIn('backend_storage_limit',updated['commitMessageStatus']['issues'])
        self.assertEqual(updated['commitMessage'],expected)
        for size in (255,256,512,513):
            parts=['x'*min(120,size)]
            remaining=size-len(parts[0])
            while remaining:
                length=min(120,remaining-2)
                parts.append('x'*length)
                remaining-=length+2
            operations=[{'message':part} for part in parts]
            w.options['commitMessageCombinedLimit']=512
            status=combined_status(w,operations,'; '.join(parts))
            self.assertEqual(status['bytes'],size)
            self.assertEqual('combined_message_limit' in status['issues'],size>512)
            self.assertEqual('backend_storage_limit' in status['issues'],size>255)
            self.assertEqual(status['overRecommended'],size>256)

    def test_configured_limits_and_legacy_invalid_messages_fail_closed_without_registry_loss(self):
        for invalid in (0,-1,True,'512',None,1.5):
            w=Workspace()
            with self.assertRaises(ValueError):w.configure({'commitMessageCombinedLimit':invalid})
            self.assertEqual(w.options,{})
        w=fixture([1],CHECKS);w.select(all=True)
        correct(w,'offset',{'b':'1'},'x'*120)
        w.options['commitMessageCombinedLimit']=119
        self.assertFalse(w.persistence_record(0)['persistenceReady'])
        # Preserve legacy text for explicit resolution; never silently rewrite registry messages.
        w.provenance[0]['message']='Legacy café message'
        record=w.persistence_record(0)
        self.assertEqual(record['commitMessage'],'Legacy café message')
        self.assertIn('invalid_operation_message',record['commitMessageStatus']['issues'])
        self.assertFalse(record['persistenceReady'])

    def test_short_defaults_keep_complete_parameters_and_never_truncate_large_values(self):
        from provenance import message
        defaults=[('set',{'value':'5'}),('offset',{'b':'2.25'}),('calibrate',{'a':'1.1','b':'-0.2'}),('restore',{})]
        for operation,parameters in defaults:
            result=default_message(operation,parameters)
            self.assertLessEqual(len(result.encode('ascii')),120)
            self.assertEqual(message(result),result)
        w=fixture([1],CHECKS);w.select(all=True)
        number='1.'+'2'*150
        summary,_=correct(w,'set',{'value':number})
        self.assertIn('parameters in registry',summary['commitMessage'])
        self.assertEqual(w.value_tokens[0],number)
        self.assertEqual(w.provenance[0]['parameters']['value'],number)
        parameters={'scope':'all','slots':[1,2,3,4],'checks':[{'slot':slot,'type':'flagConstants','window':'30min','thresh':0.001,'min_periods':10} for slot in range(1,5)]}
        default=default_message('qc',parameters)
        self.assertLessEqual(len(default.encode('ascii')),120)
        self.assertIn('1,2,3,4',default)
        self.assertEqual(len(parameters['checks']),4)

    def test_shared_gate_supports_future_mutations_without_new_api_or_audit_models(self):
        w=fixture([1],CHECKS)
        for operation,parameters in [('human_review',{'status':'accepted'}),('reference_substitution',{'reference':'read-only A','tolerance':'1min'})]:
            text=default_message(operation,parameters)
            prepared=stage_operation(w,[0],operation,parameters,text,w.revision+1)
            self.assertTrue(prepared['provenance'][-1]['message'].strip())
            self.assertEqual(w.provenance,[])
        with self.assertRaises(ValueError):stage_operation(w,[0],'human_review',{},' ',1)

if __name__=='__main__':unittest.main()
