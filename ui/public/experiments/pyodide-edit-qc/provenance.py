"""Compact session operation registry and exact, read-only persistence projection.

Messages live once per operation. Each observation points to its last operation;
uint32 target indices and int32 previous-operation links store the association chain.
No before/after snapshots or HTTP writes are kept here.
"""
import json
import math
from datetime import datetime, timezone
from decimal import Decimal, localcontext
import numpy as np


OPERATION_MESSAGE_BYTES = 120
RECOMMENDED_COMBINED_BYTES = 256
DEFAULT_COMBINED_BYTES = 512
# Verified in istSOS4 Commit.message VARCHAR(255) and Column(String(255)).
BACKEND_MESSAGE_CHARACTERS = 255


def combined_limit(options):
    limit = options.get('commitMessageCombinedLimit', DEFAULT_COMBINED_BYTES)
    if type(limit) is not int or limit < 1:
        raise ValueError('Combined commit-message limit must be a positive integer byte count')
    return limit


def message(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('A non-empty commit message is required')
    if any(not 32 <= ord(c) <= 126 for c in value):
        raise ValueError('Commit messages require printable ASCII; no newlines or control characters')
    if len(value.encode('ascii')) > OPERATION_MESSAGE_BYTES:
        raise ValueError('Operation commit messages must not exceed 120 bytes')
    return value.strip()


def compact_number(value):
    try:
        number = Decimal(str(value))
        if not number.is_finite():
            raise ValueError('Non-finite parameter')
        with localcontext() as context:
            context.prec = max(1, len(number.as_tuple().digits))
            scientific = str(number.normalize())
            plain = format(number, 'f')
            if '.' in plain:
                plain = plain.rstrip('0').rstrip('.')
            return min((plain, scientific), key=len)
    except (ValueError, ArithmeticError):
        return json.dumps(value, ensure_ascii=True, separators=(',', ':'))


def default_message(operation, parameters):
    if not isinstance(operation, str) or not operation.strip():
        raise ValueError('An operation type is required')
    label = {'set': 'Set value', 'offset': 'Offset', 'calibrate': 'Calibrate', 'restore': 'Restore original values', 'qc': 'Run QC'}.get(operation, operation.replace('_', ' ').capitalize())
    if operation == 'set':
        text = f"Set value={compact_number(parameters['value'])}"
    elif operation == 'offset':
        text = f"Offset b={compact_number(parameters['b'])}"
    elif operation == 'calibrate':
        text = f"Calibrate a={compact_number(parameters['a'])}, b={compact_number(parameters['b'])}"
    elif operation == 'restore':
        text = label
    elif operation == 'interpolate':
        policy = 'explicit anchors' if parameters.get('anchor_mode') == 'explicit' else 'nearest QC-passed anchors' if parameters.get('qc_passed_only') else 'nearest finite anchors'
        text = f'Interpolate; {policy}'
        if parameters.get('max_gap_seconds') is not None:
            text += f"; max gap={compact_number(parameters['max_gap_seconds'])}s"
    elif operation == 'drift':
        text = f"Drift {compact_number(parameters['initial'])} to {compact_number(parameters['final'])}; {parameters['start']} to {parameters['end']}"
        if (model := parameters.get('model', 'linear')) != 'linear':
            key = 'curvature' if model == 'exponential' else 'midpoint'
            text = f"{model.capitalize()} {text}; {key}={compact_number(parameters[key])}"
    elif operation == 'missing':
        text = 'Set result missing'
    elif operation == 'reject':
        text = 'Reject observations (human review)'
    elif operation in ('reference_replace', 'reference_calibrate', 'reference_mean', 'reference_median'):
        kind=operation.removeprefix('reference_')
        ids=','.join(json.dumps(r['sourceId'],ensure_ascii=True)+'/'+json.dumps(r['id'],ensure_ascii=True) for r in parameters['references'])
        text=f"Ref {kind} {ids}; {parameters['alignment']}"
        if kind=='calibrate':text+=f"; a={compact_number(parameters['factor'])},b={compact_number(parameters['offset'])}"
        if kind in ('mean','median'):text+=f"; min={parameters['min_inputs']}"+('; include primary' if parameters['include_primary'] else '')
        if parameters.get('tolerance_seconds') is not None:text+=f"; tol={compact_number(parameters['tolerance_seconds'])}s"
        if parameters.get('max_gap_seconds') is not None:text+=f"; gap={compact_number(parameters['max_gap_seconds'])}s"
        if parameters['qc_passed_only']:text+='; QC passed'
        if len(text.encode('ascii'))>OPERATION_MESSAGE_BYTES:
            text=f"Ref {kind} "+','.join(r['slot'] for r in parameters['references'])+'; exact Datastream IDs/parameters in registry'
    elif operation == 'human_review' and parameters.get('state') in ('accepted','rejected','not_reviewed'):
        text = {'accepted':'Human accepted','rejected':'Human rejected','not_reviewed':'Review reset'}[parameters['state']]
        if parameters.get('scope') == 'visible': text += ' interval'
        elif parameters.get('scope') == 'automatic_passed': text += ' automatically passed'
        elif parameters.get('scope') == 'all_non_missing': text += ' all except no data'
    elif operation == 'qc':
        checks = []
        for check in parameters['checks']:
            details = ','.join(f'{key}={compact_number(value)}' for key, value in check.items() if key not in ('slot', 'type', 'column'))
            checks.append(f"{check['slot']}:{check['type']}" + (f'({details})' if details else ''))
        text = f"QC {parameters['scope']}: " + ', '.join(checks)
        if len(text.encode('ascii')) > OPERATION_MESSAGE_BYTES:
            # Select a short description; complete parameters stay in the registry.
            text = f"QC {parameters['scope']}: checks " + ','.join(str(slot) for slot in parameters['slots']) + ' (stored parameters)'
    else:
        text = label + ': ' + json.dumps(parameters, sort_keys=True, ensure_ascii=True, separators=(',', ':'))
    if len(text.encode('ascii')) > OPERATION_MESSAGE_BYTES:
        text = label + ' (exact parameters in registry)'
    return message(text)


def combined_status(w, operations, text):
    size = len(text.encode('utf-8', errors='surrogatepass'))
    limit = combined_limit(w.options)
    issues = []
    if not text.strip():issues.append('missing_message')
    for op in operations:
        try:
            message(op['message'])
        except ValueError:
            issues.append('invalid_operation_message')
            break
    if size > limit:
        issues.append('combined_message_limit')
    if len(text) > BACKEND_MESSAGE_CHARACTERS:
        issues.append('backend_storage_limit')
    return {'bytes': size, 'recommendedBytes': RECOMMENDED_COMBINED_BYTES, 'limitBytes': limit,
            'backendLimitCharacters': BACKEND_MESSAGE_CHARACTERS,
            'overRecommended': size > RECOMMENDED_COMBINED_BYTES,
            'requiresResolution': bool(issues), 'issues': issues}


def qc_parameters(w, slots, scope):
    if scope not in ('selected', 'all', 'affected') or not slots or any(type(s) is not int or s not in w.options.get('runnableSlots', []) for s in slots):
        raise ValueError('Choose runnable stored checks and a valid QC scope')
    slots = sorted(set(slots))
    constraints = w.options.get('constraints') or []
    return {'scope': scope, 'slots': slots,
            'checks': [{**constraints[slot - 1], 'slot': slot} for slot in slots],
            'samplingFrequency': w.options.get('samplingFrequency')}


def stage_operation(w, targets, operation, parameters, commit_message, revision, direct_targets=None, after=None):
    """Prepare associations only; the caller publishes these with its working arrays."""
    commit_message = message(commit_message)
    if not isinstance(operation, str) or not operation.strip():
        raise ValueError('An operation type is required')
    ids = np.unique(np.asarray(targets, dtype='int64'))
    if len(ids) and (ids[0] < 0 or ids[-1] >= w.count or np.any(~w.window[ids])):
        raise ValueError('Operation provenance targets must belong to the primary interval')
    if not len(ids):
        return {}
    if w.count > np.iinfo(np.uint32).max or len(w.provenance) >= np.iinfo(np.int32).max:
        raise ValueError('Provenance index capacity exceeded')
    effects = np.full(len(ids),255,dtype='uint8')
    resets = np.zeros(len(ids),dtype='uint8')
    replacements = np.zeros(len(ids),dtype='uint8')
    if after is not None:
        for position,index in enumerate(ids):
            effects[position] = difference(w,int(index),{},after)
            resets[position] = 255 ^ difference(w,int(index),{'baseline':True},after)
        keep = effects != 0
        ids,effects,resets = ids[keep],effects[keep],resets[keep]
        replacements = np.zeros(len(ids),dtype='uint8')
        if not len(ids): return {}
        # Quality pairs are assignments. Numerical affine/drift corrections retain their causal chain.
        replacements[:] = effects & 254
        if operation in ('set','restore','missing','interpolate') or (operation.startswith('reference_') and not parameters.get('include_primary')):
            replacements |= effects & 1
    operation_id = len(w.provenance)
    heads = w.operation_heads.copy()
    record = {'id': operation_id, 'operation': operation,
              'parameters': json.loads(json.dumps(parameters, allow_nan=False)),
              'message': commit_message, 'targets': ids.astype('uint32'),
              'previous': heads[ids].copy(), 'count': len(ids), 'effects':effects, 'resets':resets, 'replacements':replacements,
              'defaultMessage':commit_message == default_message(operation,parameters),
              'timestamp': datetime.now(timezone.utc).isoformat(), 'revision': revision}
    direct = ids if direct_targets is None else np.unique(np.asarray(direct_targets, dtype='int64'))
    if after is not None: direct = direct[np.isin(direct,ids)]
    if len(direct) and not np.all(np.isin(direct, ids)):
        raise ValueError('Direct targets must be associated with this operation')
    record['directTargets'] = record['targets'] if np.array_equal(direct, ids) else direct.astype('uint32')
    heads[ids] = operation_id
    return {'provenance': [*w.provenance, record], 'operation_heads': heads}


def operations_for(w, index):
    result = []
    operation_id = int(w.operation_heads[index])
    while operation_id >= 0:
        record = w.provenance[operation_id]
        # Keep scalar dtype aligned: a Python int can promote/copy the entire uint32 target array.
        position = int(np.searchsorted(record['targets'], np.uint32(index)))
        if position >= len(record['targets']) or int(record['targets'][position]) != index:
            raise ValueError('Broken observation provenance association')
        exported = {key: record[key] for key in ('id', 'operation', 'message', 'count', 'timestamp', 'revision')}
        exported['parameters'] = json.loads(json.dumps(record['parameters']))
        direct = record['directTargets']
        direct_position = int(np.searchsorted(direct, np.uint32(index)))
        exported['effect'] = 'direct' if direct_position < len(direct) and int(direct[direct_position]) == index else 'dependency'
        result.append(exported)
        operation_id = int(record['previous'][position])
    result.reverse()
    return result


_ABSENT = object()


def token_equal(left, right):
    if left == right:
        return True
    if left is _ABSENT or right is _ABSENT:
        return False
    def equal(a, b):
        if type(a) is not type(b):
            return False
        if isinstance(a, dict):
            return a.keys() == b.keys() and all(equal(a[key], b[key]) for key in a)
        if isinstance(a, list):
            return len(a) == len(b) and all(equal(x, y) for x, y in zip(a, b))
        return a == b
    return equal(json.loads(left, parse_int=Decimal, parse_float=Decimal), json.loads(right, parse_int=Decimal, parse_float=Decimal))


def result_number(value):
    """Convert a JSON number to the binary64 stored by BulkObservations."""
    number = float(value)
    if not math.isfinite(number) or (number == 0 and value != 0):
        raise ValueError('Result is outside the finite float8 range')
    return number


def result_equal(left, right):
    # Only top-level JSON numbers are stored in resultNumber. Keep exact
    # comparison for other result types, quality, identifiers and versions.
    if left == right:
        return True
    if all(isinstance(token, str) and token and token[0] in '-0123456789' for token in (left, right)):
        a, b = (json.loads(token, parse_int=Decimal, parse_float=Decimal) for token in (left, right))
        try:
            return result_number(a) == result_number(b)
        except ValueError:
            return a == b
    return token_equal(left, right)


def persistence_record(w, index, details=True):
    """Return the loaded persisted projection as exact JSON field tokens, never floats."""
    if not w.ready or not 0 <= index < w.count or not w.window[index]:
        raise ValueError('Choose an observation in the loaded primary interval')
    original = baseline_row(w,index)
    draft = working_row(w,index)
    changed = [key for key, equal in (('result', result_equal), ('resultQuality', token_equal))
               if not equal(original.get(key, _ABSENT), draft.get(key, _ABSENT))]
    if not changed:
        return None
    operations = effective_operations(w, index, details)
    combined = '; '.join(op['message'] for op in operations)
    status = combined_status(w, operations, combined)
    identifier = original.get('@iot.id', original.get('id'))
    return {'index': index, 'idToken': identifier, 'original': original, 'draft': draft,
            'changedFields': changed, 'operations': operations, 'commitMessage': combined,
            'commitMessageStatus': status, 'persistenceReady': not status['requiresResolution'],
            'qualityPending': bool(w.quality_pending[index]),
            'staleSlots': [slot for slot in range(1, len(w.reason_codes)) if w.stale[index] & (1 << slot)]}


def persistence_page(w, cursor=0, limit=25, revision=None):
    if not w.ready or type(cursor) is not int or not 0 <= cursor <= w.count or type(limit) is not int or not 1 <= limit <= 200:
        raise ValueError('Invalid bounded persistence projection request')
    if revision is not None and revision != w.revision:
        raise ValueError('Workspace changed; restart persistence projection')
    candidates = np.flatnonzero(w.window & (w.value_modified | (w.current_quality != w.quality)))
    rows = []
    for index in candidates[np.searchsorted(candidates, cursor):]:
        record = persistence_record(w, int(index))
        if record is not None:
            rows.append(record)
        if len(rows) == limit:
            return {'rows': rows, 'nextCursor': int(index) + 1 if index + 1 < w.count else None, 'revision': w.revision}
    return {'rows': rows, 'nextCursor': None, 'revision': w.revision}


def state_tokens(w, index, view):
    original = w.exact_row(index)
    if view.get('baseline'):
        row=baseline_row(w,index)
        code=int(w.baseline_quality[index])
        return row.get('result',_ABSENT),row.get('resultQuality',_ABSENT),w.qualityInfo.get(code,{}).get('mask')
    if view.get('original'):
        code = int(w.quality[index])
        return original.get('result',_ABSENT),original.get('resultQuality',_ABSENT),w.qualityInfo.get(code,{}).get('mask')
    code = int(view.get('current_quality',w.current_quality)[index])
    quality = original.get('resultQuality',_ABSENT) if code == int(w.quality[index]) else view.get('qualityTokens',w.qualityTokens)[code]
    return view.get('value_tokens',w.value_tokens).get(index,original.get('result',_ABSENT)),quality,view.get('qualityInfo',w.qualityInfo).get(code,{}).get('mask')


def difference(w,index,before,after,compare_result=token_equal):
    a,aq,am = state_tokens(w,index,before)
    b,bq,bm = state_tokens(w,index,after)
    bits = int(not compare_result(a,b))
    if token_equal(aq,bq):return bits
    checks=len(w.options.get('constraints') or [])
    if am is None or bm is None or type(json.loads(aq,parse_int=Decimal,parse_float=Decimal)) is not type(json.loads(bq,parse_int=Decimal,parse_float=Decimal)):
        # Keep representation/presence changes distinct from known pair changes.
        bits |= 128
    for slot,bit in [(0,2),*[(s,1 << (s+1)) for s in range(1,checks+1)],(checks+1,64)]:
        if am is None or bm is None or ((int(am) >> (2*slot)) & 3) != ((int(bm) >> (2*slot)) & 3):bits |= bit
    return bits


def effective_operations(w,index,details=True):
    live=difference(w,index,{'baseline':True},{},compare_result=result_equal)
    result=[];operation_id=int(w.operation_heads[index])
    floor=int(w.persisted_heads[index])
    while operation_id>floor and live:
        record=w.provenance[operation_id]
        position=int(np.searchsorted(record['targets'],np.uint32(index)))
        if position>=len(record['targets']) or int(record['targets'][position])!=index:raise ValueError('Broken observation provenance association')
        reset=int(record.get('resets',np.zeros(1,dtype='uint8'))[position]) if 'resets' in record else 0
        effects=int(record['effects'][position]) if 'effects' in record else 255
        relevant=live & effects & (255 ^ reset)
        if relevant:
            item={k:record[k] for k in ('id','operation','message','count','timestamp','revision')}
            if details:item['parameters']=json.loads(json.dumps(record['parameters']))
            direct=record['directTargets'];p=int(np.searchsorted(direct,np.uint32(index)))
            item['effect']='direct' if p<len(direct) and int(direct[p])==index else 'dependency'
            item['components']=relevant
            item['changedChecks']=[s for s in range(1,len(w.options.get('constraints') or [])+1) if relevant & (1 << (s+1))]
            if record['operation']=='qc' and record.get('defaultMessage') and record['message']==default_message('qc',record['parameters']):
                checks={c['slot']:c['type'] for c in record['parameters']['checks']}
                names=[{'flagNAN':'Missing','flagZScore':'Z-score','flagByVariance':'Variance'}.get(checks[s],checks[s].removeprefix('flag')) for s in item['changedChecks'] if s in checks]
                if relevant & 2:names.append('data state')
                if relevant & 128:names.append('quality encoding')
                item['message']='QC '+', '.join(names) if names else record['message']
            result.append(item)
        live &= 255 ^ (reset | (int(record['replacements'][position]) if 'replacements' in record else 0))
        operation_id=int(record['previous'][position])
    result.reverse()
    return result


def working_row(w,index):
    row=dict(w.exact_row(index))
    if index in w.value_tokens:row['result']=w.value_tokens[index]
    if w.current_quality[index]!=w.quality[index]:row['resultQuality']=w.qualityTokens[int(w.current_quality[index])]
    return row


def baseline_row(w,index):
    row=dict(w.exact_row(index))
    if index in w.baseline_values:row['result']=w.baseline_values[index]
    if w.baseline_quality[index]!=w.quality[index]:row['resultQuality']=w.qualityTokens[int(w.baseline_quality[index])]
    return row
