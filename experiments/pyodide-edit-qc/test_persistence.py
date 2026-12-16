"""Versioned persistence protocol, using an exact-token in-memory server; no HTTP/database writes."""
import json
import math
import unittest
from decimal import Decimal
import numpy as np
from test_review import fixture,review
from test_commit_plan import prepare
from test_corrections import apply
from provenance import baseline_row,working_row,operations_for

META=json.dumps({'@iot.id':1,'name':'Temperature','observationType':'http://www.opengis.net/def/observationType/OGC-OM/2.0/OM_Measurement'})


def page(rows):
    return '{"value":['+','.join('{'+','.join(json.dumps(k)+':'+v for k,v in row.items())+'}' for row in rows)+']}'


def source(flags=None,values=None,capture=True):
    w=fixture(flags if flags is not None else [15,15,15],values)
    w.options['primary']={'observationType':json.loads(META)['observationType']}
    exact=w.exact_row
    if capture:w.exact_row=lambda i:{**exact(i),'systemTimeValidity':'"version-1"','Commit':'{"@iot.id":1}'}
    return w


class Server:
    def __init__(self,w):self.rows={w.exact_row(i)['@iot.id']:dict(w.exact_row(i)) for i in w.table_order};self.version=1;self.requests=[]
    def read(self,w):return page([self.rows[w.exact_row(int(i))['@iot.id']] for i in w.upload.active['ids'] if w.exact_row(int(i))['@iot.id'] in self.rows])
    def patch(self,body,message,skip=()):
        self.requests.append((body,message));self.version+=1
        for item in json.loads(body):
            fields=item['components'];pos=fields.index('@iot.id')
            for values in item['dataArray']:
                key=str(values[pos])
                if key in skip:continue
                for field,value in zip(fields,values):
                    if field!='@iot.id':self.rows[key][field]=json.dumps(value,separators=(',',':'))
                self.rows[key]['systemTimeValidity']=json.dumps('version-'+str(self.version));self.rows[key]['Commit']=json.dumps({'@iot.id':self.version})


def begin(w,allow_pending=False):
    prepare(w);w.upload_command('begin',metadata_text=META,allow_pending=allow_pending,acknowledge_race=True)
    while w.upload.phase=='preparing':w.upload_command('validate_step')
    return w.upload.status()


def successful_batch(w,server):
    batch=w.upload_command('next')
    if batch['done']:return batch
    ready=w.upload_command('read_page',text=server.read(w))
    if not ready.get('ready'):return ready
    w.upload_command('sending');server.patch(ready['body'],ready['message'])
    outcome=w.upload_command('patch_result',status=200)
    assert outcome['status']['confirmed']==w.upload.totals[1]
    return w.upload_command('read_page',text=server.read(w))


class PersistenceTests(unittest.TestCase):
    def test_success_uses_unique_groups_and_reconciles_latest_baseline(self):
        w=source();server=Server(w);w.select(keys=['0','1']);review(w,'accepted');w.select(keys=['2']);review(w,'rejected')
        before=w.values.copy(),w.quality.copy();begin(w)
        while True:
            result=successful_batch(w,server)
            if result.get('done'):break
            self.assertFalse(result['status']['error'])
        state=w.upload.status();self.assertEqual(state['confirmed'],3);self.assertEqual(state['remaining'],0);self.assertEqual(state['completedGroups'],2)
        self.assertEqual([r[1] for r in server.requests],['Human accepted','Human rejected'])
        submitted=[row[0] for body,_ in server.requests for item in json.loads(body) for row in item['dataArray']]
        self.assertEqual(len(set(submitted)),3);self.assertIn(9007199254740993,submitted)
        self.assertFalse(w.upload_command('finish')['locked'])
        self.assertEqual(prepare(w)['counts']['upload'],0)
        np.testing.assert_equal(w.values,before[0]);np.testing.assert_equal(w.quality,before[1])
        self.assertEqual(w.exact_row(0)['resultQuality'],'15');self.assertEqual(baseline_row(w,0)['resultQuality'],'63')
        self.assertEqual(w.export_page(mode='complete')['rows'][0][2],63)

    def test_additional_edits_and_reset_use_confirmed_baseline_not_original(self):
        w=source([15]);server=Server(w);w.select(all=True);apply(w,'offset',{'b':'1'});begin(w,allow_pending=True)
        successful_batch(w,server);w.upload_command('finish')
        self.assertEqual(prepare(w)['counts']['upload'],0)
        w.select(all=True);review(w,'accepted');self.assertEqual(w.persistence_record(0)['commitMessage'],'Human accepted')
        self.assertEqual(w.persistence_record(0)['original']['result'],'2')
        self.assertEqual(w.exact_row(0)['result'],'1')
        w.reset_workspace(confirmed=True)
        self.assertEqual(w.values[0],2);self.assertEqual(prepare(w)['counts']['upload'],0)
        self.assertEqual(w.pending[0],2)  # unresolved QC is not silently cleared by persistence or reset
        w.select(all=True);apply(w,'offset',{'b':'1'})
        self.assertEqual(w.persistence_record(0)['commitMessage'],'Offset b=1')
        self.assertEqual(len(w.provenance),1)

    def test_external_values_versions_and_deleted_observations_block_patch(self):
        for change in ('result','resultQuality','systemTimeValidity','deleted'):
            with self.subTest(change=change):
                w=source([15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
                key=w.exact_row(0)['@iot.id']
                if change=='deleted':server.rows.pop(key)
                else:server.rows[key][change]={'result':'99','resultQuality':'11','systemTimeValidity':'"version-2"'}[change]
                w.upload_command('next');result=w.upload_command('read_page',text=server.read(w))
                self.assertFalse(result['ready']);self.assertEqual(result['status']['conflicts'],1)
                with self.assertRaises(ValueError):w.upload_command('sending')
                self.assertEqual(server.requests,[])

    def test_200_requires_readback_and_detects_row_level_partial_updates(self):
        w=source([15,15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
        w.upload_command('next');ready=w.upload_command('read_page',text=server.read(w));w.upload_command('sending')
        server.patch(ready['body'],ready['message'],skip=[w.exact_row(1)['@iot.id']])
        pending=w.upload_command('patch_result',status=200)
        self.assertEqual(pending['status']['confirmed'],0)
        result=w.upload_command('read_page',text=server.read(w))['status']
        self.assertEqual((result['confirmed'],result['failed'],result['remaining']),(1,1,1))
        self.assertEqual(prepare(w)['counts']['upload'],1)
        w.upload_command('configure',metadata_text=META);w.upload_command('next',purpose='retry')
        w.upload_command('read_page',text=server.read(w));successful_batch(w,server)
        self.assertEqual(w.upload.status()['confirmed'],2)
        allids=[row[0] for body,_ in server.requests for item in json.loads(body) for row in item['dataArray']]
        self.assertEqual(allids.count(9007199254740993),1)

    def test_stop_keeps_confirmed_rows_and_resume_never_resubmits_them(self):
        w=source([15]*205);server=Server(w);w.select(all=True);review(w,'accepted');state=begin(w)
        self.assertEqual(state['batches'],3)
        successful_batch(w,server);state=w.upload_command('stop')
        self.assertEqual((state['confirmed'],state['remaining']),(100,105))
        self.assertEqual(prepare(w)['counts']['upload'],105)
        with self.assertRaises(ValueError):w.correction_preview('offset',{'b':'1'})
        w.upload_command('configure',metadata_text=META)
        while not successful_batch(w,server).get('done'):pass
        self.assertEqual(w.upload.status()['confirmed'],205)
        ids=[row[0] for body,_ in server.requests for item in json.loads(body) for row in item['dataArray']]
        self.assertEqual(len(ids),len(set(ids)))

    def test_ambiguous_failure_stays_uncertain_until_explicit_target_reconciliation(self):
        for persisted in (False,True):
            with self.subTest(persisted=persisted):
                w=source([15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
                w.upload_command('next');ready=w.upload_command('read_page',text=server.read(w));w.upload_command('sending')
                if persisted:server.patch(ready['body'],ready['message'])
                state=w.upload_command('patch_result',status=None,error='lost response')['status']
                self.assertEqual(state['uncertain'],1);self.assertEqual(state['confirmed'],0)
                self.assertTrue(w.upload_command('next')['done'])  # never silently retry ambiguous requests
                with self.assertRaises(ValueError):w.upload_command('finish')
                w.upload_command('next',purpose='reconcile');state=w.upload_command('read_page',text=server.read(w))['status']
                if persisted:
                    self.assertEqual((state['reconciled'],state['uncertain'],state['confirmed']),(1,0,0))
                    w.upload_command('finish');self.assertEqual(prepare(w)['counts']['upload'],0)
                else:self.assertEqual(state['uncertain'],1)

    def test_known_failures_can_be_retried_only_after_baseline_recheck(self):
        for code in (400,401,403,404,409,413,422):
            with self.subTest(code=code):
                w=source([15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
                w.upload_command('next');w.upload_command('read_page',text=server.read(w));w.upload_command('sending')
                self.assertEqual(w.upload_command('patch_result',status=code)['status']['failed'],1)
                w.upload_command('configure',metadata_text=META);w.upload_command('next',purpose='retry')
                self.assertEqual(w.upload_command('read_page',text=server.read(w))['status']['safe'],1)
                successful_batch(w,server);self.assertEqual(w.upload.status()['confirmed'],1)

    def test_missing_version_metadata_and_pending_guards(self):
        w=source([15]);w.select(all=True);apply(w,'set',{'value':'1.0000000000000002'})
        with self.assertRaises(ValueError):begin(w)
        state=begin(w,allow_pending=True)
        self.assertEqual(state['phase'],'ready')
        w.upload_command('finish');w.reset_workspace(confirmed=True)
        w.select(all=True);review(w,'accepted');begin(w)
        w.upload_command('next');row=baseline_row(w,0);row.pop('systemTimeValidity')
        result=w.upload_command('read_page',text=page([row]))
        self.assertFalse(result['ready']);self.assertIn('versioning',result['status']['error'])

    def test_corrections_round_trip_at_binary64_precision(self):
        from test_references import descriptor,load
        cases = [
            ('interpolate', {}, 0.16666666666666666),
            ('calibrate', {'a':'1.0000000000000002','b':'0.00000000000000005'}, 9.000000000000002),
            ('drift', {'start':'2025-01-01T00:00:00Z','end':'2025-01-01T00:06:00Z',
                       'initial':'0','final':'1'}, 9.166666666666666),
            ('reference_mean', {'references':['ref1','ref2'],'min_inputs':2}, 1.0000000000000002),
            ('reference_median', {'references':['ref1','ref2'],'min_inputs':2}, 1.0000000000000002),
        ]
        for operation, params, expected in cases:
            with self.subTest(operation=operation):
                w=source([15]*7,[0,9,None,None,None,None,1])
                w.options['primary'].update(descriptor())
                if operation.startswith('reference_'):
                    load(w,[1.0000000000000002]*7)
                    load(w,[1.0000000000000004]*7,slot='ref2',id='3')
                w.select(keys=['1']);apply(w,operation,params)
                draft=w.value_tokens[1]
                self.assertIsInstance(w.values[1],np.float64)
                self.assertEqual(w.values[1],expected)
                self.assertNotEqual(Decimal(draft),Decimal(str(expected)))
                server=Server(w);begin(w,allow_pending=True)
                result=successful_batch(w,server)
                self.assertEqual(result['status']['confirmed'],1)
                item=json.loads(server.requests[0][0])[0]
                self.assertEqual(item['dataArray'][0][item['components'].index('result')].hex(),expected.hex())
                self.assertEqual(w.value_tokens[1],draft)
                w.upload_command('finish');self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_finite_extremes_and_scientific_notation(self):
        for token in ('1.2345678901234567e-120','5e-324','2.2250738585072014e-308','1.7976931348623157e+308'):
            with self.subTest(token=token):
                w=source([15],values=[1e-200]);w.select(all=True)
                if token == '5e-324':
                    apply(w,'calibrate',{'a':'5e-124','b':'0'})
                else:
                    apply(w,'set',{'value':token})
                server=Server(w);begin(w,allow_pending=True)
                self.assertEqual(successful_batch(w,server)['status']['confirmed'],1)
                item=json.loads(server.requests[0][0])[0]
                self.assertEqual(item['dataArray'][0][item['components'].index('result')].hex(),float(token).hex())

    def test_payload_validation_blocks_lock_and_preserves_missing_value_contract(self):
        for token in ('null','NaN','Infinity','-Infinity','1e309','1e-400','true'):
            with self.subTest(token=token):
                w=source([15]);w.select(all=True);apply(w,'missing')
                # Inject unsupported draft tokens that corrections ordinarily cannot create.
                w.value_tokens[0]=token
                summary=prepare(w)
                self.assertFalse(summary['readiness']['payload'])
                self.assertEqual(summary['counts']['invalidPayloads'],1)
                self.assertEqual(summary['payloadErrors'][0]['id'],'9007199254740993')
                with self.assertRaisesRegex(ValueError,'9007199254740993'):
                    w.upload_command('begin',metadata_text=META,allow_pending=True,acknowledge_race=True)
                self.assertIsNone(w.upload)
                self.assertEqual(w.value_tokens[0],token)
                w.ensure_editable()
        w=source([15]);w.options['primary']['observationType']='OM_CountObservation'
        w.select(all=True);apply(w,'set',{'value':'1.5'})
        self.assertIn('integral',prepare(w)['payloadErrors'][0]['reason'])
        # An existing missing result can remain untouched in a quality-only PATCH.
        w=source([15],values=[None]);w.select(all=True);review(w,'rejected')
        server=Server(w);begin(w)
        self.assertEqual(successful_batch(w,server)['status']['confirmed'],1)
        self.assertEqual(json.loads(server.requests[0][0])[0]['components'],['@iot.id','resultQuality'])
        self.assertEqual(server.rows['9007199254740993']['result'],'null')

    def test_same_float8_spelling_is_quality_only_and_preflight_detects_one_ulp(self):
        unchanged=source([2]);unchanged.select(all=True)
        apply(unchanged,'set',{'value':'1.000000000000000000001'})
        self.assertEqual(prepare(unchanged)['counts']['upload'],0)
        for altered in (False,True):
            with self.subTest(altered=altered):
                w=source([15]);server=Server(w);w.select(all=True)
                apply(w,'set',{'value':'1.000000000000000000001'})
                state=begin(w,allow_pending=True)
                self.assertEqual(state['initial'],1)
                self.assertEqual(w.persistence_record(0)['changedFields'],['resultQuality'])
                server.rows['9007199254740993']['result']=str(math.nextafter(1.0,math.inf)) if altered else '1.000000000000000000002'
                result=successful_batch(w,server)['status']
                self.assertEqual(result['conflicts'],int(altered))
                self.assertEqual(result['confirmed'],int(not altered))
                if not altered:
                    self.assertEqual(json.loads(server.requests[0][0])[0]['components'],['@iot.id','resultQuality'])
                    w.upload_command('finish')
                    self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_ambiguous_readback_compares_exact_float8_values(self):
        for altered in (False,True):
            with self.subTest(altered=altered):
                w=source([15]);server=Server(w);w.select(all=True)
                apply(w,'set',{'value':'1.0000000000000002220446049250313'})
                begin(w,allow_pending=True)
                w.upload_command('next');ready=w.upload_command('read_page',text=server.read(w))
                w.upload_command('sending');server.patch(ready['body'],ready['message'])
                w.upload_command('patch_result',status=None,error='lost response')
                if altered:server.rows['9007199254740993']['result']='1.0000000000000004'
                w.upload_command('next',purpose='reconcile')
                status=w.upload_command('read_page',text=server.read(w))['status']
                self.assertEqual(status['uncertain'],int(altered))
                self.assertEqual(status['reconciled'],int(not altered))
                if not altered:
                    w.upload_command('finish')
                    self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_readback_loss_is_uncertain_and_payload_freeze_is_enforced(self):
        w=source([15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
        w.upload_command('next');w.upload_command('read_page',text=server.read(w));w.upload_command('sending');w.upload_command('patch_result',status=200)
        state=w.upload_command('read_failed',error='readback network failure')
        self.assertEqual(state['uncertain'],1)
        for call in (lambda:w.begin_qc([1],'all'),lambda:w.reset_workspace(confirmed=True),lambda:w.edit_operation_message(0,'Changed')):
            with self.assertRaises(ValueError):call()

    def test_qc_only_two_modified_observations_are_the_only_rows_submitted(self):
        from test_local_qc import finish
        w=source([15]*5,values=[1,100,1,1,100]);server=Server(w)
        w.begin_qc([1],'all');finish(w);state=begin(w)
        self.assertEqual(state['initial'],2)
        successful_batch(w,server)
        rows=json.loads(server.requests[0][0])[0]['dataArray']
        self.assertEqual([r[0] for r in rows],[9007199254740994,9007199254740997])
        self.assertEqual(server.requests[0][1],'QC Range')
        w.upload_command('finish');self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_combined_numerical_qc_and_human_changes_make_one_final_version(self):
        from test_local_qc import finish
        w=source([3]);server=Server(w);w.select(all=True);apply(w,'offset',{'b':'1'})
        w.begin_qc([1],'all');finish(w);review(w,'accepted');begin(w)
        successful_batch(w,server)
        self.assertEqual(len(server.requests),1)
        self.assertEqual(server.requests[0][1],'Offset b=1; QC Range; Human accepted')
        self.assertEqual(w.upload.status()['confirmed'],1)
        self.assertEqual(w.exact_row(0)['result'],'1');self.assertEqual(working_row(w,0)['result'],'2')
        w.upload_command('finish');self.assertEqual(prepare(w)['counts']['upload'],0)

    def test_active_request_guards_and_source_type_change(self):
        w=source([15]);server=Server(w);w.select(all=True);review(w,'accepted');begin(w)
        w.upload_command('next');w.upload_command('read_page',text=server.read(w));w.upload_command('sending')
        for call in (lambda:w.upload_command('configure',metadata_text=META),lambda:w.upload_command('next')):
            with self.assertRaises(ValueError):call()
        w.upload_command('patch_result',status=403)
        changed=json.loads(META);changed['observationType']='OM_CountObservation'
        with self.assertRaisesRegex(ValueError,'observationType changed'):w.upload_command('configure',metadata_text=json.dumps(changed))
        w.upload_command('configure',metadata_text=META)
        w.upload_command('next',purpose='retry');w.upload_command('read_page',text=server.read(w))
        successful_batch(w,server)
        with self.assertRaises(ValueError):w.upload.set_state(0,0)
        self.assertEqual(w.upload.status()['confirmed'],1)

    def test_stale_observation_type_cannot_open_session(self):
        w=source([15]);w.select(all=True);review(w,'accepted');prepare(w)
        changed=json.dumps({'@iot.id':1,'observationType':'OM_CountObservation'})
        with self.assertRaisesRegex(ValueError,'observationType changed'):
            w.upload_command('begin',metadata_text=changed,acknowledge_race=True)
        self.assertIsNone(w.upload)

if __name__=='__main__':unittest.main()
