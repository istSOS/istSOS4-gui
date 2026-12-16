"""Atomic human review, independent of automatic check outcomes and pending work."""
import math
import numpy as np
import pandas as pd
from corrections import Preview
from engine import set_slot
from provenance import default_message, message


class Review(Preview):
    def __init__(self, w, parameters, commit_message=None):
        if not w.ready:raise ValueError('Open a workspace first')
        checks = len(w.options.get('constraints') or [])
        if w.job is not None or w.reference_loading is not None:
            raise ValueError('Wait for the current workspace operation')
        if w.options.get('qualityMode') != 'bitmask' or not 0 <= checks <= 4:
            raise ValueError('Human review requires a supported stored bitmask layout')
        state, scope = parameters.get('state'), parameters.get('scope','selected')
        if state not in ('accepted','rejected','not_reviewed') or scope not in ('selected','visible','automatic_passed','all_non_missing'):
            raise ValueError('Choose a supported review state and scope')
        advance = parameters.get('advance',False)
        if type(advance) is not bool or (scope != 'selected' and state != 'accepted') or (advance and scope != 'visible'):
            raise ValueError('Invalid bulk review action')
        normalized = {'state':state,'scope':scope,'advance':advance}
        if scope == 'visible':
            start,end=parameters.get('start'),parameters.get('end')
            if isinstance(start,bool) or isinstance(end,bool) or not isinstance(start,(int,float)) or not isinstance(end,(int,float)) or not math.isfinite(start) or not math.isfinite(end) or start >= end:
                raise ValueError('Choose a visible temporal interval')
            normalized.update(start=start,end=end)
            targets=w.scope_indices(start,end)
        else:targets=np.flatnonzero(w.selected & w.window) if scope=='selected' else w.table_order
        if not len(targets):raise ValueError('No observations in the review scope')
        self.operation,self.parameters='human_review',normalized
        self.commit_message=message(default_message(self.operation,normalized) if commit_message is None else commit_message)
        self.revision,self.selection_revision,self.reference_revision=w.revision,w.selection_revision,w.reference_revision
        self.classifications,self.new_quality={},[]
        self.codes,self.quality_tokens=dict(w.qualityCodes),dict(w.qualityTokens)
        self.values,self.tokens=w.values,w.value_tokens
        self.quality,self.has_draft=w.current_quality.copy(),w.has_draft.copy()
        # Review cannot clear, set or recompute scientific dependency state.
        self.stale,self.pending,self.quality_pending=w.stale,w.pending,w.quality_pending
        self.states,self.reasons=w.outcome_states,w.reason_codes
        self.touched=np.zeros(w.count,dtype='bool')
        reasons={};changed=[];pending_count=0;override_count=0
        new_state={'not_reviewed':0,'rejected':2,'accepted':3}[state]
        bulk=scope!='selected'
        for i in targets:
            i=int(i);info=w.qualityInfo.get(int(w.current_quality[i]),{})
            mask=info.get('mask');token=w.qualityTokens[int(w.current_quality[i])]
            reason=None
            pending=bool(w.pending[i] or w.stale[i] or w.quality_pending[i])
            if mask is None and token!='null':reason='unknown_review_quality'
            elif scope == 'all_non_missing':
                if not np.isfinite(w.values[i]) or (mask is not None and (int(mask) & 3) == 0):reason='missing_or_invalid'
            elif bulk:
                if mask is not None and ((int(mask) >> (2*(checks+1))) & 3)==2:reason='previously_rejected'
                elif pending:reason='pending_revalidation'
                elif not np.isfinite(w.values[i]):reason='missing_or_invalid'
                elif not info.get('automaticPassed',False):reason='automatic_not_passed'
            if reason:
                reasons[reason]=reasons.get(reason,0)+1;continue
            mask=int(mask) if mask is not None else (3 if np.isfinite(w.values[i]) else 0)
            updated=set_slot(mask,checks+1,new_state)
            if pending:pending_count+=1
            if updated==mask:
                reasons['unchanged']=reasons.get('unchanged',0)+1;continue
            if state=='accepted' and (pending or not info.get('automaticPassed',False) or not np.isfinite(w.values[i]) or (scope == 'all_non_missing' and ((mask >> (2*(checks+1))) & 3) == 2)):override_count+=1
            token=str(updated)
            if token not in self.codes:
                code=len(self.codes)+1;self.codes[token]=code;self.quality_tokens[code]=token;self.new_quality.append([code,token])
            self.quality[i]=self.codes[token];self.has_draft[i]=True;changed.append(i)
        self.indices=np.array(changed,dtype='int64');self.provenance_targets=self.indices
        self.summary={'operation':self.operation,'parameters':normalized,'affected':len(changed),'skipped':len(targets)-len(changed),'reasons':reasons,
                      'current':{},'proposed':{},'revalidation':0,'conservativeSlots':[],'revision':w.revision,'commitMessage':self.commit_message,
                      'review':{'state':state,'scope':scope,'targets':len(targets),'pending':pending_count,'overrides':override_count,'advance':advance}}
        self.context = w.table_context
        if scope == 'visible':self.summary['review']['interval']=[pd.Timestamp(int(value*1e6),tz='UTC').isoformat() for value in (start,end)]
        self.next_navigation=None
        if advance:
            duration=end-start
            overlap=float((w.navigation or {}).get('overlap',0))
            self.next_navigation={'mode':'browse','action':'date','at':start+duration-(overlap if overlap<duration else 0),'duration':duration,'overlap':overlap if overlap<duration else 0}

    def commit(self,w,commit_message=None):
        if self.parameters['scope'] == 'visible' and self.context != w.table_context:
            raise ValueError('Stale preview: visible interval changed; preview again')
        if not len(self.indices):
            if self.revision != w.revision or self.selection_revision != w.selection_revision or self.reference_revision != w.reference_revision:
                raise ValueError('Stale preview: workspace or selection changed; preview again')
            message(self.commit_message if commit_message is None else commit_message)
            w.correction=None
            result={'state':w.state(),'affected':0,'revision':w.revision}
        else:result=super().commit(w,commit_message)
        if self.next_navigation is not None:result['nextNavigation']=self.next_navigation
        return result
