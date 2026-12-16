"""Python-owned effective persistence groups, bounded bulk bodies and workbook rows."""
import json
import re
from array import array
from decimal import Decimal
import numpy as np
import pandas as pd
from provenance import persistence_record, difference, result_equal, result_number, working_row

MAX_BYTES = 256 * 1024


def integer_id(token):
    if token is None: return False
    try: value=json.loads(token)
    except (ValueError,TypeError):return False
    return type(value) is int and -9223372036854775808 <= value <= 9223372036854775807


class Plan:
    def __init__(self,w):
        self.w=w;self.revision=w.revision;self.baseline_revision=w.baseline_revision;self.position=0
        self.ids=w.table_order
        self.groups=[];self.group_lookup={};self.seen={};self.operations={}
        self.counts={'total':len(self.ids),'unchanged':0,'upload':0,'numerical':0,'automatic':0,'human':0,'dataState':0,'otherQuality':0,'pending':0,'invalidMessages':0,'invalidIdentifiers':0,'duplicateIdentifiers':0}
        primary = w.options.get('primary') or {}
        self.datastream_id = str(primary.get('id', ''))
        self.observation_type = primary.get('observationType') or ''
        self.invalid_payloads = 0
        self.payload_errors = []
        self.upload_mask=np.zeros(w.count,dtype='bool')

    def step(self,limit=1000):
        self.check()
        for index in self.ids[self.position:self.position+limit]:
            i=int(index);row=self.w.exact_row(i);identifier=row.get('@iot.id',row.get('id'))
            try:
                value=json.loads(identifier,parse_float=Decimal)
                key=('number',Decimal(value)) if type(value) in (int,Decimal) else ('string',value) if isinstance(value,str) else ('invalid',identifier)
                duplicate=key in self.seen
                if not duplicate:self.seen[key]=None
            except (TypeError,ValueError):
                key=('invalid',identifier);duplicate=key in self.seen
                if not duplicate:self.seen[key]=None
            if duplicate:self.counts['duplicateIdentifiers']+=1
            if not integer_id(identifier):self.counts['invalidIdentifiers']+=1
            if self.w.pending[i] or self.w.stale[i] or self.w.quality_pending[i]:self.counts['pending']+=1
            record=persistence_record(self.w,i,details=False)
            if record is None:
                self.counts['unchanged']+=1;continue
            if self.seen[key] is not None:continue
            self.counts['upload']+=1
            self.upload_mask[i]=True
            try:
                body = bulk_body(self.datastream_id, [record], self.observation_type)
                if len(body.encode('utf-8')) > MAX_BYTES:
                    raise ValueError('Observation exceeds the BulkObservations request byte limit')
            except ValueError as error:
                self.invalid_payloads += 1
                if len(self.payload_errors) < 25:
                    self.payload_errors.append({'id': identifier, 'reason': str(error)})
            bits=difference(self.w,i,{'baseline':True},{},compare_result=result_equal)
            for name,mask in [('numerical',1),('automatic',60),('human',64),('dataState',2),('otherQuality',128)]:
                if bits & mask:self.counts[name]+=1
            if not record['persistenceReady']:self.counts['invalidMessages']+=1
            text=record['commitMessage']
            if text not in self.group_lookup:
                self.group_lookup[text]=len(self.groups)
                self.groups.append({'message':text,'members':array('I'),'valid':record['persistenceReady']})
            self.seen[key]=self.group_lookup[text]
            group=self.groups[self.group_lookup[text]];group['members'].append(i);group['valid'] &= record['persistenceReady']
            for op in record['operations']:self.operations[op['id']]=self.operations.get(op['id'],0)+1
        self.position=min(len(self.ids),self.position+limit)
        if self.position==len(self.ids):self.seen.clear()
        return {'processed':self.position,'total':len(self.ids),'done':self.position==len(self.ids)}

    def check(self):
        if self.revision!=self.w.revision or self.baseline_revision!=self.w.baseline_revision:raise ValueError('Workspace changed; prepare Review & Commit again')

    def summary(self):
        self.check()
        if self.position!=len(self.ids):raise ValueError('Persistence preparation is incomplete')
        counts={**self.counts,'groups':len(self.groups),'batches':sum((len(g['members'])+99)//100 for g in self.groups),
                'invalidPayloads':self.invalid_payloads}
        consistent=sum(len(g['members']) for g in self.groups)==counts['upload']
        primary=self.w.options.get('primary') or {}
        valid_stream=integer_id(str(primary.get('id','')))
        ready={'messages':counts['invalidMessages']==0,'qc':counts['pending']==0,'uniqueIdentifiers':counts['duplicateIdentifiers']==0,'identifiers':counts['invalidIdentifiers']==0 and valid_stream,'groups':consistent,'payload':self.invalid_payloads==0}
        ready['projection']=ready['groups'] and ready['uniqueIdentifiers'] and ready['identifiers']
        return {'counts':counts,'readiness':ready,'revision':self.revision,'primary':primary,'interval':self.w.options.get('temporalExtent'),'operations':len(self.operations),'payloadErrors':self.payload_errors}

    def group_page(self,offset=0,limit=25):
        self.summary();bounds(offset,limit)
        total=self.counts['upload']
        return {'rows':[{'id':i,'message':g['message'],'count':len(g['members']),'percentage':len(g['members'])/total*100 if total else 0,'valid':g['valid']} for i,g in enumerate(self.groups[offset:offset+limit],offset)],'total':len(self.groups),'offset':offset,'revision':self.revision}

    def group(self,group):
        self.summary()
        if type(group) is not int or not 0<=group<len(self.groups):raise ValueError('Choose a commit-message group')
        return self.groups[group]

    def observation_page(self,group,offset=0,limit=25):
        g=self.group(group);bounds(offset,limit)
        return {'rows':[persistence_record(self.w,i,details=False) for i in g['members'][offset:offset+limit]],'total':len(g['members']),'offset':offset,'revision':self.revision}

    def operation_page(self,offset=0,limit=25):
        self.summary();bounds(offset,limit);ids=sorted(self.operations)
        return {'rows':[{'id':i,'operation':self.w.provenance[i]['operation'],'message':self.w.provenance[i]['message'],'count':self.operations[i]} for i in ids[offset:offset+limit]],'total':len(ids),'offset':offset,'revision':self.revision}

    def bulk_page(self,group,offset=0,limit=1000):
        g=self.group(group);bounds(offset,limit,1000)
        summary=self.summary()
        if not g['valid'] or not all(summary['readiness'][key] for key in ('projection','payload')):raise ValueError('Resolve persistence projection, payload or message problems before preparing bulk requests')
        text=bulk_body(self.datastream_id,[persistence_record(self.w,int(i),details=False) for i in g['members'][offset:offset+limit]],self.observation_type)
        return {'body':text,'headers':{'commit-message':g['message'],'Content-Type':'application/json'},'nextOffset':offset+limit if offset+limit<len(g['members']) else None,'revision':self.revision}

    def export_page(self,mode,cursor=0,limit=1000):
        self.summary();bounds(cursor,limit,1000)
        if mode not in ('modified','complete'):raise ValueError('Choose modified or complete export')
        rows=[];position=cursor
        while position<min(len(self.ids),cursor+limit):
            i=int(self.ids[position]);position+=1
            if mode=='modified' and not self.upload_mask[i]:continue
            record=persistence_record(self.w,i,details=False)
            if mode=='modified' and record is None:continue
            original=self.w.exact_row(i);draft=working_row(self.w,i)
            stamp=json.loads(original.get('phenomenonTime','null'))
            if not isinstance(stamp,str):raise ValueError('Cannot export an invalid timestamp')
            times=[]
            for part in stamp.split('/'):
                t=pd.Timestamp(part.strip());t=t.tz_localize('UTC') if t.tzinfo is None else t
                if pd.isna(t):raise ValueError('Cannot export an invalid timestamp')
                times.append(re.sub(r'([+-]\d{2}):(\d{2})$',r'\1\2',t.isoformat()))
            rows.append(['/'.join(times),excel_cell(draft.get('result')),excel_cell(draft.get('resultQuality'),quality=True),record['commitMessage'] if record else '',original.get('@iot.id',original.get('id','')),draft.get('result',''),draft.get('resultQuality','')])
        return {'rows':rows,'cursor':position,'done':position>=len(self.ids),'processed':position,'total':len(self.ids),'revision':self.revision}


    def export_metadata(self,mode):
        summary=self.summary();w=self.w;primary=w.options.get('primary') or {}
        if not len(self.ids):raise ValueError('No observations to export')
        last=pd.Timestamp(w.times[int(self.ids[-1])],tz='UTC')
        if pd.isna(last):raise ValueError('Cannot export invalid timestamps')
        stamp=last.ceil('s').strftime('%Y%m%d%H%M%S%z')
        station=re.sub(r'[\\/:*?"<>|\x00-\x1f]','_',primary.get('thing') or primary.get('name') or 'observations').rstrip('. ') or 'observations'
        name=re.sub(r'[\\/*?:\[\]\x00-\x1f]','_',primary.get('name') or 'Datastream').strip("'")[:31] or 'Datastream'
        if name.lower() in ('commit summary','exact data notes'):name=(name[:26]+'_data')
        return {'filename':station+'_'+stamp+'.xlsx','sheetName':name,'summary':summary,'mode':mode}


def excel_cell(token,quality=False):
    if token is None:return ''
    value=json.loads(token,parse_int=Decimal,parse_float=Decimal)
    if value is None:return ''
    if quality and isinstance(value,Decimal) and value == int(value) and 0<=value<=4095:return int(value)
    # Every numerical result cell is text: no binary64/Excel 15-digit loss or formula interpretation.
    return str(value) if isinstance(value,(str,Decimal)) else token


def bounds(offset,limit,maximum=200):
    if type(offset) is not int or offset<0 or type(limit) is not int or not 1<=limit<=maximum:raise ValueError('Invalid bounded review request')


def reject_nonfinite(token):
    raise ValueError(f'{token} is not a valid JSON value')


def result_payload(token, observation_type):
    value = json.loads(token, parse_int=Decimal, parse_float=Decimal, parse_constant=reject_nonfinite)
    kind = observation_type.rsplit('/', 1)[-1]
    if kind in ('OM_Measurement', 'OM_CountObservation') and not isinstance(value, Decimal):
        raise ValueError(f'{kind} requires a finite numerical result and cannot store null')
    if kind == 'OM_TruthObservation' and type(value) is not bool:
        raise ValueError('Truth observations require boolean results')
    if kind == 'OM_CategoryObservation' and not isinstance(value, str):
        raise ValueError('Category observations require text results')
    if isinstance(value, Decimal):
        number = result_number(value)
        if kind == 'OM_CountObservation' and value != value.to_integral_value():
            raise ValueError('Count observations require integral results')
        return json.dumps(number, allow_nan=False)
    if not isinstance(value, (dict, bool, str)):
        raise ValueError('BulkObservations cannot store this result type (including null)')
    return token


def bulk_body(datastream_id,records,observation_type=''):
    sets={}
    for record in records:
        if record is None:raise ValueError('Bulk body cannot contain an unchanged observation')
        fields=tuple(record['changedFields']);values=[record['idToken']]
        for field in fields:
            token=record['draft'][field]
            if field == 'result':
                token = result_payload(token, observation_type)
            elif isinstance(json.loads(token, parse_constant=reject_nonfinite), str):
                # The backend binds resultQuality strings as JSON text.
                token = json.dumps(token)
            values.append(token)
        sets.setdefault(fields,[]).append('['+','.join(values)+']')
    parts=['{"Datastream":{"@iot.id":'+str(datastream_id)+'},"components":'+json.dumps(['@iot.id',*fields])+',"dataArray":['+','.join(rows)+']}' for fields,rows in sets.items()]
    return '['+','.join(parts)+']'
