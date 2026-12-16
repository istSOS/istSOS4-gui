"""Immutable exact observation stores and reference alignment, owned by Python."""
from collections import Counter
from decimal import Decimal, localcontext
import numpy as np
import pandas as pd
from workspace import Workspace
from corrections import decimal, token_decimal, decimal_context


def compatible(primary, reference):
    if not isinstance(primary, dict) or not isinstance(reference, dict): raise ValueError('Invalid reference metadata')
    for descriptor in (primary, reference):
        if not all(isinstance(descriptor.get(key), dict) for key in ('observedProperty', 'unit')):
            raise ValueError('Missing or invalid reference property/unit metadata')
        if not all(isinstance(descriptor.get(key), str) and descriptor[key] for key in ('id', 'sourceId')):
            raise ValueError('Missing exact Datastream identity')
    a, b = primary.get('observedProperty') or {}, reference.get('observedProperty') or {}
    same_property = (a.get('definition') and a.get('definition') == b.get('definition')) if a.get('definition') and b.get('definition') else (
        primary.get('sourceId') == reference.get('sourceId') and a.get('id') and a.get('id') == b.get('id'))
    if not same_property: raise ValueError('Reference ObservedProperty is incompatible or cannot be verified')
    a, b = primary.get('unit') or {}, reference.get('unit') or {}
    same_unit = bool(a.get('symbol')) and a.get('symbol') == b.get('symbol') and a.get('definition', '') == b.get('definition', '')
    if not a.get('definition') and a.get('name') and b.get('name'):
        same_unit = same_unit and a['name'] == b['name']
    if not same_unit: raise ValueError('Reference measurement units are incompatible or cannot be verified; no unit conversion is performed')


def duration_ns(value, required=False, allow_zero=False):
    if value is None or isinstance(value, str) and not value.strip():
        if required: raise ValueError('Nearest alignment requires an explicit maximum tolerance in seconds')
        return None
    number = decimal(value)
    with localcontext() as context:
        decimal_context(context, [number])
        ns = number * 1000000000
        if ns < 0 or (not allow_zero and ns < 1) or ns > np.iinfo(np.int64).max:
            raise ValueError('Choose a valid non-negative tolerance or positive maximum gap')
        return int(ns)


class Reference(Workspace):
    def __init__(self, slot, descriptor):
        super().__init__()
        self.slot, self.descriptor = slot, descriptor

    def finalize(self):
        self._finalize_arrays()
        duplicate = np.zeros(self.count, bool)
        positions = np.flatnonzero(np.diff(self.index) == 0)
        duplicate[self.order[positions]] = True
        duplicate[self.order[positions + 1]] = True
        self.duplicate = duplicate
        self.ready = True
        for a in (self.times,self.values,self.quality,self.order,self.index,self.offsets,self.window,self.table_order,self.duplicate): a.flags.writeable = False
        return self.summary()

    def summary(self):
        return {'slot':self.slot,'name':self.descriptor.get('name',''), 'id':self.descriptor['id'],
                'sourceId':self.descriptor['sourceId'],'unit':self.descriptor['unit']['symbol'],
                'count':self.count,'invalidTimestamps':self.count-len(self.order),
                'duplicateObservations':int(self.duplicate.sum())}

    def dispose(self):
        self.__dict__.clear()

    def value(self, i):
        return token_decimal(self.exact_row(int(i)).get('result','null'))

    def eligible(self, passed_only):
        eligible = np.isfinite(self.values) & ~self.duplicate
        if passed_only:
            passed = [code for code, info in self.qualityInfo.items() if info.get('automaticPassed',False)]
            eligible &= np.isin(self.quality,passed)
        return eligible

    def align(self, target_times, method, tolerance=None, max_gap=None, passed_only=False):
        """Bounded-to-selected-target numeric alignment; no observation is modified."""
        if method not in ('exact','nearest','linear'): raise ValueError('Choose exact, nearest or linear alignment')
        tolerance = duration_ns(tolerance, required=method=='nearest', allow_zero=True) if method=='nearest' else None
        max_gap = duration_ns(max_gap) if method=='linear' else None
        eligible = self.eligible(passed_only)
        anchors = self.order[eligible[self.order]]
        anchor_times = self.times[anchors]
        located = np.searchsorted(self.index,target_times)
        values, reasons, qualities = [], [], []
        for stamp, position in zip(target_times,located):
            stamp = int(stamp); position = int(position)
            value, reason, quality = None, None, 'unknown'
            chosen = None
            if stamp == pd.NaT.value: reason='invalid_timestamp'
            elif not len(self.index) or stamp < self.index[0] or stamp > self.index[-1]: reason='outside_reference'
            elif position < len(self.index) and self.index[position] == stamp and self.duplicate[self.order[position]]:
                reason='ambiguous_reference'
            elif method=='exact' or (method=='linear' and position < len(self.index) and self.index[position] == stamp and eligible[self.order[position]]):
                if position == len(self.index) or self.index[position] != stamp: reason='no_exact_reference'
                else: chosen=int(self.order[position])
            elif method=='nearest':
                choices=[p for p in (position-1,position) if 0 <= p < len(self.index)]
                distance=min(abs(int(self.index[p])-stamp) for p in choices)
                nearest=[p for p in choices if abs(int(self.index[p])-stamp)==distance]
                if distance > tolerance: reason='reference_tolerance'
                elif len(nearest)>1: reason='ambiguous_nearest'
                else: chosen=int(self.order[nearest[0]])
            else:
                l=int(np.searchsorted(anchor_times,stamp,side='left'))-1
                r=int(np.searchsorted(anchor_times,stamp,side='right'))
                if l<0 or r>=len(anchors): reason='reference_anchors'
                else:
                    a,b=int(anchors[l]),int(anchors[r]); span=int(self.times[b])-int(self.times[a])
                    if max_gap is not None and span>max_gap: reason='reference_gap'
                    else:
                        x,y=self.value(a),self.value(b)
                        with localcontext() as context:
                            decimal_context(context,[x,y])
                            value=x+(y-x)*Decimal(stamp-int(self.times[a]))/Decimal(span)
                        labels={self.qualityClasses.get(int(self.quality[i]),'unknown') for i in (a,b)}
                        quality=next(iter(labels)) if len(labels)==1 else 'mixed'
            if chosen is not None:
                quality=self.qualityClasses.get(int(self.quality[chosen]),'unknown')
                if self.duplicate[chosen]: reason='ambiguous_reference'
                elif not np.isfinite(self.values[chosen]): reason='missing_reference'
                elif not eligible[chosen]: reason='reference_qc'
                else: value=self.value(chosen)
            values.append(value);reasons.append(reason);qualities.append(quality)
        return values,reasons,qualities

    def plot(self,start=None,end=None,budget=4000):
        lo=0 if start is None else int(np.searchsorted(self.index,int(start*1e6),'left'))
        hi=len(self.index) if end is None else int(np.searchsorted(self.index,int(end*1e6),'right'))
        ids=self.order[lo:hi]; budget=max(100,min(int(budget),4000))
        points=[]
        # M4 plus missing/gap separators; every numeric point is an exact stored observation.
        if len(ids)>budget//2:
            span=max(1,int(self.times[ids[-1]])-int(self.times[ids[0]])+1)
            bucket=np.minimum(((self.times[ids]-self.times[ids[0]]).astype('float64')/span*max(1,budget//7)).astype('int64'),max(1,budget//7)-1)
            groups=np.split(ids,np.flatnonzero(np.diff(bucket))+1)
        else: groups=[np.array([i]) for i in ids]
        previous=None
        for group in groups:
            if not len(group):continue
            times=self.times[group];ys=self.values[group].copy();ys[self.duplicate[group]]=np.nan
            finite=np.flatnonzero(np.isfinite(ys))
            keep={0,len(group)-1}
            if len(finite):keep.update((int(finite[np.argmin(ys[finite])]),int(finite[np.argmax(ys[finite])])))
            missing=np.flatnonzero(~np.isfinite(ys))
            if len(missing):keep.add(int(missing[0]))
            if previous is not None and self.cadence and int(times[0])-previous>self.cadence*1.5:points.append([(previous+int(times[0]))/2e6,None])
            entries=[]
            for k in sorted(keep):
                i=int(group[k]);valid=np.isfinite(ys[k]) and not self.duplicate[i]
                entries.append([float(times[k]/1e6),float(ys[k]) if valid else None,i,pd.Timestamp(times[k],tz='UTC').isoformat(),str(self.value(i)) if valid else None])
            gaps=np.flatnonzero(np.diff(times)>self.cadence*1.5) if self.cadence else []
            if len(gaps):
                k=int(gaps[0]);entries.append([(int(times[k])+int(times[k+1]))/2e6,None]);entries.sort(key=lambda x:x[0])
            points.extend(entries);previous=int(times[-1])
        return {**self.summary(),'points':points}


def prepare_reference(w, operation, parameters, targets):
    slots=parameters.get('references') or []
    if not isinstance(slots,list) or len(slots)>2 or any(not isinstance(s,str) for s in slots) or len(set(slots))!=len(slots) or any(s not in w.references for s in slots):
        raise ValueError('Choose loaded reference Datastreams')
    include=parameters.get('include_primary',False)
    passed=parameters.get('qc_passed_only',False)
    if type(include) is not bool or type(passed) is not bool:raise ValueError('Invalid reference input preference')
    method=operation.removeprefix('reference_')
    if method not in ('replace','calibrate','mean','median'):raise ValueError('Unknown reference correction')
    if not slots:raise ValueError('Choose at least one reference Datastream')
    if method in ('replace','calibrate') and (len(slots)!=1 or include):raise ValueError('Substitution requires exactly one reference')
    minimum=1 if method in ('replace','calibrate') else parameters.get('min_inputs',1)
    if isinstance(minimum,str) and minimum.isdigit():minimum=int(minimum)
    if type(minimum) is not int or minimum<1 or minimum>len(slots)+int(include):raise ValueError('Choose a minimum valid input count within the selected inputs')
    alignment=parameters.get('alignment','exact')
    tolerance=parameters.get('tolerance_seconds')
    max_gap=parameters.get('max_gap_seconds')
    # Validate once even if all selected timestamps are invalid/unmatched.
    if alignment not in ('exact','nearest','linear'):raise ValueError('Choose an alignment method')
    if alignment=='nearest':duration_ns(tolerance,required=True,allow_zero=True)
    if alignment=='linear':duration_ns(max_gap)
    factor=decimal(parameters.get('factor','1')) if method=='calibrate' else Decimal(1)
    offset=decimal(parameters.get('offset','0')) if method=='calibrate' else Decimal(0)
    aligned=[];refs=[]
    for slot in slots:
        ref=w.references[slot]
        compatible(w.options.get('primary') or {},ref.descriptor)
        values,reasons,qualities=ref.align(w.times[targets],alignment,tolerance,max_gap,passed)
        aligned.append((slot,values,reasons,qualities))
        refs.append({'slot':slot,'name':ref.descriptor.get('name',''),'id':ref.descriptor['id'],'sourceId':ref.descriptor['sourceId'],
                     'matched':sum(v is not None for v in values),'unmatched':sum(v is None for v in values),
                     'qualityCounts':dict(Counter(qualities)),
                     'reasons':dict(Counter(r for r in reasons if r))})
    normalized={'references':[{'slot':s,'id':w.references[s].descriptor['id'],'sourceId':w.references[s].descriptor['sourceId']} for s in slots],
                'alignment':alignment,'tolerance_seconds':str(decimal(tolerance)) if alignment=='nearest' else None,
                'max_gap_seconds':str(decimal(max_gap)) if alignment=='linear' and max_gap is not None and str(max_gap).strip() else None,
                'include_primary':include,'qc_passed_only':passed,'min_inputs':minimum,'factor':str(factor),'offset':str(offset)}
    detail={'method':method,'alignment':alignment,'references':refs,'matched':0,'unmatched':0,'eligibleInputs':0,
            'minInputs':minimum,'includePrimary':include,'qcPassedOnly':passed,'samples':[]}
    def propose(position,i,token):
        inputs=[];sample=[]
        for slot,values,reasons,qualities in aligned:
            value=values[position]
            if value is not None:inputs.append(value)
            if len(detail['samples'])<25:sample.append({'slot':slot,'value':str(value) if value is not None else None,'quality':qualities[position],'reason':reasons[position]})
        if include and np.isfinite(w.values[i]):inputs.append(token_decimal(token))
        detail['eligibleInputs']+=len(inputs)
        reason=None;result=None
        if len(inputs)<minimum:
            detail['unmatched']+=1
            reason=next((reasons[position] for _,_,reasons,_ in aligned if reasons[position]),'insufficient_reference_inputs') if len(slots)==1 and not include else 'insufficient_reference_inputs'
        else:
            detail['matched']+=1
            with localcontext() as context:
                decimal_context(context,[*inputs,factor,offset])
                if method=='calibrate':result=inputs[0]*factor+offset
                elif method=='mean':result=sum(inputs)/len(inputs)
                elif method=='median':
                    ordered=sorted(inputs);n=len(ordered);result=ordered[n//2] if n%2 else (ordered[n//2-1]+ordered[n//2])/2
                else:result=inputs[0]
        if len(detail['samples'])<25:
            detail['samples'].append({'time':pd.Timestamp(w.times[i],tz='UTC').isoformat() if w.times[i]!=pd.NaT.value else None,
                                      'inputs':sample,'eligible':len(inputs),'proposed':str(result) if result is not None else None,'reason':reason})
        return (None,None,reason) if reason else (str(result),float(result),None)
    return normalized,propose,{'reference':detail}
