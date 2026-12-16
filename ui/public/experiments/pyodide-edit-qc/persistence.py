"""Frozen sequential upload protocol. HTTP is outside Python; all state decisions live here."""
import json
import numpy as np
import pandas as pd
from workspace import field_texts,row_texts
from provenance import baseline_row,working_row,result_equal,token_equal,_ABSENT
from commit_plan import MAX_BYTES, bulk_body

MAX_ROWS=100
SAFE_FAILURES={400,401,403,404,405,409,413,415,422}


def version(row):
    parts={}
    if 'systemTimeValidity' in row:parts['systemTimeValidity']=row['systemTimeValidity']
    commit=row.get('Commit')
    if commit and commit!='null':
        fields=field_texts(commit)
        if '@iot.id' in fields or 'id' in fields:parts['Commit']=fields.get('@iot.id',fields.get('id'))
    return json.dumps(parts,sort_keys=True) if parts else None


def same_version(before,after):
    if before is None:return True
    if after is None:return False
    a,b=json.loads(before),json.loads(after)
    return all(key in b and token_equal(value,b[key]) for key,value in a.items())


def baseline_version(w,i):
    code=int(w.baseline_version_codes[i])
    return w.baseline_version_tokens[code] if code else version(w.exact_row(i))


def same_time(a,b):
    if token_equal(a,b):return True
    def instants(token):
        raw=json.loads(token)
        if not isinstance(raw,str):return raw
        stamps=[]
        for part in raw.split('/'):
            stamp=pd.Timestamp(part);stamp=stamp.tz_localize('UTC') if stamp.tzinfo is None else stamp
            stamps.append(stamp.value)
        return stamps
    try:return instants(a)==instants(b)
    except (TypeError,ValueError,OverflowError):return False


def match(row,expected):
    if not same_time(row.get('phenomenonTime',_ABSENT),expected.get('phenomenonTime',_ABSENT)):return 'timestamp changed'
    if not result_equal(row.get('result',_ABSENT),expected.get('result',_ABSENT)):return 'result changed'
    if not token_equal(row.get('resultQuality',_ABSENT),expected.get('resultQuality',_ABSENT)):return 'resultQuality changed'
    return None


class Upload:
    def __init__(self,w,metadata_text,allow_pending=False,acknowledge_race=False):
        if type(allow_pending) is not bool or acknowledge_race is not True:raise ValueError('Explicit concurrency warning confirmation is required')
        if w.commit_projection is None:raise ValueError('Prepare Review & Commit first')
        summary=w.commit_projection.summary()
        if not all(summary['readiness'][key] for key in ('projection','messages')):raise ValueError('Resolve persistence readiness problems first')
        if not summary['readiness']['payload']:
            problem = summary['payloadErrors'][0]
            raise ValueError(f"Unsupported payload for observation {problem['id']}: {problem['reason']}")
        if summary['counts']['pending'] and not allow_pending:raise ValueError('Confirm outstanding QC requirements explicitly')
        if not summary['counts']['upload']:raise ValueError('No observations require upload')
        if w.job is not None or w.correction is not None or w.reference_loading is not None:raise ValueError('Finish active workspace operations first')
        self.w=w;self.plan=w.commit_projection;self.revision=w.revision
        self.check_metadata(metadata_text)
        self.states=np.zeros(w.count,dtype='uint8');self.group_for=np.full(w.count,-1,dtype='int32')
        self.group_left=[len(g['members']) for g in self.plan.groups]
        for group,g in enumerate(self.plan.groups):self.group_for[np.asarray(g['members'],dtype='uint32')]=group
        self.initial=summary['counts']['upload'];self.totals={0:self.initial,1:0,2:0,3:0,4:0,5:0}
        self.phase='preparing';self.error='';self.errors=[];self.completed_groups=0;self.batches=[]
        self.build_group=0;self.build_offset=0;self.active=None;self.attempt=0;self.last_batch=0
        self.prepared_count=0;self.allow_pending=allow_pending

    def check(self):
        if self.w.revision!=self.revision:raise ValueError('Frozen workspace changed unexpectedly')

    def status(self):
        settled=self.totals[1]+self.totals[5]
        return {'locked':True,'phase':self.phase,'initial':self.initial,'confirmed':self.totals[1],'reconciled':self.totals[5],
                'remaining':self.initial-settled,'safe':self.totals[0],'failed':self.totals[2],'uncertain':self.totals[3],'conflicts':self.totals[4],
                'percentage':settled/self.initial*100,'groups':len(self.plan.groups),'completedGroups':self.completed_groups,
                'batch':self.last_batch,'batches':len(self.batches),'group':self.active['group']+1 if self.active else None,
                'message':self.plan.groups[self.active['group']]['message'] if self.active else '',
                'prepared':self.prepared_count,'error':self.error,'errors':list(self.errors)}

    def set_state(self,i,state):
        old=int(self.states[i])
        if old==state:return
        if old in (1,5):raise ValueError('Confirmed observations cannot be resubmitted or reclassified')
        self.totals[old]-=1;self.totals[state]+=1;self.states[i]=state
        group=int(self.group_for[i])
        if state in (1,5) and old not in (1,5):
            self.group_left[group]-=1
            if not self.group_left[group]:self.completed_groups+=1

    def problem(self,i,reason):
        if len(self.errors)<25:self.errors.append({'id':self.w.exact_row(int(i)).get('@iot.id'),'reason':reason})
        self.error=reason

    def check_metadata(self, metadata_text):
        raw = json.loads(metadata_text)
        if str(raw.get('@iot.id', raw.get('id'))) != self.plan.datastream_id:
            raise ValueError('Primary Datastream identity changed')
        if (raw.get('observationType') or '') != self.plan.observation_type:
            raise ValueError('Datastream observationType changed; reload its configuration before writing')

    def configure(self,metadata_text):
        if self.phase in ('sending','verifying','ready_to_send','preflight','retry','reconcile'):raise ValueError('Finish the active upload request first')
        self.check();self.check_metadata(metadata_text)
        self.active=None;self.error=''
        self.phase='ready' if self.build_group==len(self.plan.groups) else 'preparing'
        return self.status()

    def body(self,ids,group):
        from provenance import persistence_record
        records=[]
        for i in ids:
            record=persistence_record(self.w,int(i),details=False)
            if record is None:raise ValueError('Frozen upload contains an unchanged observation')
            records.append(record)
        text=bulk_body(self.plan.datastream_id,records,self.plan.observation_type)
        if len(text.encode('utf-8'))>MAX_BYTES:raise ValueError('Bulk request exceeds the application byte limit')
        return text

    def validate_step(self):
        self.check()
        if self.phase!='preparing':return self.status()
        try:
            g=self.plan.groups[self.build_group];count=min(MAX_ROWS,len(g['members'])-self.build_offset)
            while True:
                ids=g['members'][self.build_offset:self.build_offset+count]
                try:self.body(ids,self.build_group);break
                except ValueError as error:
                    if 'byte limit' not in str(error) or count==1:raise
                    count=max(1,count//2)
            self.batches.append((self.build_group,self.build_offset,count));self.prepared_count+=count
            self.build_offset+=count
            if self.build_offset==len(g['members']):self.build_group+=1;self.build_offset=0
            if self.build_group==len(self.plan.groups):self.phase='ready'
        except Exception as error:self.phase='paused';self.error=str(error)
        return self.status()

    def next(self,purpose='preflight',cursor=0):
        self.check()
        if self.active is not None:raise ValueError('Finish the active batch before scheduling another')
        if self.build_group!=len(self.plan.groups):raise ValueError('Validate all payloads before upload')
        if purpose not in ('preflight','retry','reconcile'):raise ValueError('Invalid upload read purpose')
        if type(cursor) is not int or not 0<=cursor<=len(self.batches):raise ValueError('Invalid batch cursor')
        allowed={'preflight':(0,),'retry':(2,),'reconcile':(3,4)}[purpose]
        for position in range(cursor,len(self.batches)):
            group,offset,count=self.batches[position]
            ids=np.array([i for i in self.plan.groups[group]['members'][offset:offset+count] if int(self.states[i]) in allowed],dtype='uint32')
            if not len(ids):continue
            self.last_batch=position+1
            self.active={'ids':ids,'group':group,'purpose':purpose,'rows':{},'links':set(),'position':position}
            self.phase='preflight' if purpose=='preflight' else purpose;self.error=''
            return {'done':False,'nextCursor':position+1,'read':self.read_request(),'status':self.status()}
        self.active=None
        self.phase='complete' if self.totals[1]+self.totals[5]==self.initial else 'paused'
        return {'done':True,'status':self.status()}

    def read_request(self,next=None):
        ids=self.active['ids']
        return {'filter':' or '.join('id eq '+self.w.exact_row(int(i)).get('@iot.id',self.w.exact_row(int(i)).get('id')) for i in ids),'next':next}

    def read_page(self,text):
        self.check()
        if self.active is None:raise ValueError('No active upload batch')
        page=json.loads(text);rows=page.get('value')
        if not isinstance(rows,list) or len(rows)>MAX_ROWS:raise ValueError('Invalid bounded preflight response')
        expected={self.w.exact_row(int(i)).get('@iot.id',self.w.exact_row(int(i)).get('id')):int(i) for i in self.active['ids']}
        for raw in row_texts(field_texts(text)['value']):
            fields=field_texts(raw);identifier=fields.get('@iot.id',fields.get('id'))
            if identifier not in expected or identifier in self.active['rows']:raise ValueError('Unexpected or duplicate observation in preflight response')
            version(fields)  # Validate metadata for the entire bounded read before any reconciliation.
            self.active['rows'][identifier]=fields
        next=page.get('@iot.nextLink')
        if next:
            if not isinstance(next,str) or next in self.active['links']:raise ValueError('Repeated/invalid preflight pagination link')
            self.active['links'].add(next)
            return {'read':self.read_request(next),'status':self.status()}
        return self.evaluate()

    def accept(self,i,row,state):
        w=self.w;draft=working_row(w,i);source=w.exact_row(i)
        result=draft.get('result',_ABSENT)
        if result is not _ABSENT:
            if result_equal(result,source.get('result',_ABSENT)):w.baseline_values.pop(i,None)
            else:w.baseline_values[i]=result
        w.baseline_quality[i]=w.current_quality[i];w.persisted_heads[i]=w.operation_heads[i]
        token=version(row)
        if token not in w.baseline_version_lookup:
            code=len(w.baseline_version_tokens)+1;w.baseline_version_lookup[token]=code;w.baseline_version_tokens[code]=token
        w.baseline_version_codes[i]=w.baseline_version_lookup[token]
        w.baseline_revision+=1;self.set_state(i,state)

    def evaluate(self):
        purpose=self.active['purpose'];bad=False
        for index in self.active['ids']:
            i=int(index);source=baseline_row(self.w,i);draft=working_row(self.w,i)
            key=source.get('@iot.id',source.get('id'));row=self.active['rows'].get(key)
            reason='Observation deleted or inaccessible' if row is None else 'Server version metadata unavailable: versioning must be enabled' if row.get('systemTimeValidity') in (None,'null') else None
            base_match=not reason and match(row,source) is None and same_version(baseline_version(self.w,i),version(row))
            target_match=not reason and match(row,draft) is None
            if purpose=='verify':
                if target_match:self.accept(i,row,1);continue
                self.set_state(i,2 if base_match else 4);self.problem(i,reason or 'Backend did not persist the requested state (permissions/coercion or concurrent change)');bad=True
            elif purpose in ('reconcile','retry'):
                if target_match:self.accept(i,row,5);continue
                if purpose=='retry' and base_match:self.set_state(i,0);continue
                self.problem(i,reason or ('Unchanged server state does not prove an ambiguous request rolled back' if purpose=='reconcile' and base_match else 'External observation/version conflict'))
                if purpose=='retry':self.set_state(i,4)
                bad=True
            elif not base_match:
                self.set_state(i,4);self.problem(i,reason or 'External observation/version conflict');bad=True
        if purpose=='preflight' and not bad:
            self.phase='ready_to_send'
            return {'ready':True,'body':self.body(self.active['ids'],self.active['group']),'message':self.plan.groups[self.active['group']]['message'],'status':self.status()}
        self.phase='paused' if bad or purpose=='reconcile' else 'ready'
        self.active=None
        return {'ready':False,'status':self.status()}

    def sending(self):
        if self.phase!='ready_to_send':raise ValueError('A successful fresh preflight is required before PATCH')
        self.phase='sending';self.attempt+=1
        return self.status()

    def patch_result(self,status=None,error=''):
        if self.phase!='sending':raise ValueError('No request is awaiting an outcome')
        if status==200:
            self.active['purpose']='verify';self.active['rows']={};self.active['links']=set();self.phase='verifying'
            return {'read':self.read_request(),'status':self.status()}
        for i in self.active['ids']:self.set_state(int(i),2 if status in SAFE_FAILURES else 3)
        self.error=error or 'PATCH failed: '+str(status);self.phase='paused';self.active=None
        return {'status':self.status()}

    def read_failed(self,error):
        if self.active and self.active['purpose']=='verify':
            for i in self.active['ids']:
                if int(self.states[i]) not in (1,5):self.set_state(int(i),3)
        self.error=str(error);self.phase='paused';self.active=None
        return self.status()

    def stop(self):
        if self.phase in ('sending','verifying'):raise ValueError('Let the current request and readback finish first')
        self.active=None;self.phase='paused'
        return self.status()

    def finish(self):
        if self.phase in ('sending','verifying') or self.totals[3]:raise ValueError('Reconcile uncertain outcomes before releasing the frozen workspace')
        self.active=None;self.phase='closed'
        return {**self.status(),'locked':False}
