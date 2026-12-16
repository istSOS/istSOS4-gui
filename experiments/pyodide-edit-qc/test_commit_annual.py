"""One annual-size functional projection test; no benchmark or timing instrumentation."""
from datetime import datetime,timedelta,timezone
import json
import unittest
import numpy as np
from test_review import fixture,review
from test_commit_plan import prepare
from test_persistence import page,META


class AnnualProjectionTests(unittest.TestCase):
    def test_525600_unique_primary_observations_one_final_group_bounded_payload(self):
        n=525600;w=fixture([15]);w.count=w.window_count=n
        # Scale the same production workspace arrays, using a lazy immutable exact-row fixture.
        # Ingestion/raw-arena exactness is covered separately; this test exercises full-size projection.
        base=datetime(2025,1,1,tzinfo=timezone.utc)
        w.exact_row=lambda i:{'@iot.id':str(9007199254740993+int(i)),'phenomenonTime':'"'+(base+timedelta(minutes=int(i))).isoformat()+'"','result':'1','resultQuality':'15'}
        w.times=np.arange(n,dtype='int64')*60000000000+1735689600000000000
        w.order=np.arange(n,dtype='int64');w.index=w.times;w.table_order=w.order
        w.values=np.ones(n);w.original_values=w.values.copy()
        w.quality=np.ones(n,dtype='uint32');w.current_quality=w.quality.copy()
        w.baseline_quality=w.quality.copy();w.persisted_heads=np.full(n,-1,dtype='int32');w.baseline_version_codes=np.zeros(n,dtype='uint32')
        w.window=np.ones(n,dtype='bool');w.selected=np.ones(n,dtype='bool')
        for key in ['value_modified','quality_pending','has_draft']:setattr(w,key,np.zeros(n,dtype='bool'))
        w.pending=np.zeros(n,dtype='uint8');w.stale=w.pending.copy()
        w.operation_heads=np.full(n,-1,dtype='int32')
        w.outcome_states=np.zeros((2,n),dtype='uint8');w.reason_codes=np.zeros((2,n),dtype='uint32')
        review(w,'accepted')
        w.options['primary']={'observationType':json.loads(META)['observationType']}
        summary=prepare(w)
        self.assertEqual(summary['counts']['total'],n);self.assertEqual(summary['counts']['upload'],n)
        self.assertEqual(summary['counts']['groups'],1);self.assertEqual(summary['counts']['human'],n)
        self.assertTrue(summary['readiness']['projection'])
        self.assertEqual(w.commit_groups()['rows'][0]['count'],n)
        self.assertEqual(len(w.commit_observations(group=0,offset=n-25)['rows']),25)
        body=w.bulk_page(group=0,offset=n-1000,limit=1000)
        self.assertIsNone(body['nextOffset']);self.assertIn(str(9007199254740993+n-1),body['body'])
        self.assertEqual(len(w.provenance),1)
        # Exercise annual sequential persistence with exact, bounded mocked responses (no network).
        from provenance import baseline_row,working_row
        w.upload_command('begin',metadata_text=META,acknowledge_race=True)
        while w.upload.phase=='preparing':w.upload_command('validate_step')
        sent=0;requests=0
        while True:
            batch=w.upload_command('next')
            if batch['done']:break
            ids=[int(i) for i in w.upload.active['ids']]
            original=[{**baseline_row(w,i),'systemTimeValidity':'"server-initial"','Commit':'{"@iot.id":1}'} for i in ids]
            ready=w.upload_command('read_page',text=page(original))
            self.assertTrue(ready['ready']);self.assertEqual(ready['message'],'Human accepted')
            body=json.loads(ready['body']);rows=body[0]['dataArray']
            self.assertEqual(len(rows),100)
            self.assertEqual([row[0] for row in rows],list(range(9007199254740993+sent,9007199254740993+sent+100)))
            w.upload_command('sending');w.upload_command('patch_result',status=200)
            requests+=1
            final=[{**working_row(w,i),'systemTimeValidity':json.dumps('server-'+str(requests)),'Commit':json.dumps({'@iot.id':requests+1})} for i in ids]
            status=w.upload_command('read_page',text=page(final))['status'];sent+=100
            self.assertEqual(status['confirmed'],sent);self.assertEqual(status['remaining'],n-sent)
        self.assertEqual(sent,n);self.assertEqual(requests,5256)
        self.assertEqual(w.upload.status()['completedGroups'],1)
        w.upload_command('finish');self.assertEqual(prepare(w)['counts']['upload'],0)
        self.assertEqual(w.exact_row(n-1)['resultQuality'],'15')
        self.assertEqual(w.export_page(mode='complete',cursor=n-1,limit=1)['rows'][0][2],63)


if __name__=='__main__':unittest.main()
