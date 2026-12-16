"""Run against readonly backend source mounts; never import API/database machinery."""
import ast
from datetime import datetime
import json
import math
from pathlib import Path
import re
import unittest
import pandas as pd
from test_review import fixture,review
from test_commit_plan import prepare
from test_corrections import apply

BULK=Path('/verified/bulk_observation.py')
IMPORT=Path('/verified/observations.py')
UTILS=Path('/verified/utils.py')
BACKEND=Path(__file__).resolve().parents[3] / 'istSOS4'
BULK=BULK if BULK.exists() else BACKEND / 'api/app/v1/endpoints/update/bulk_observation.py'
IMPORT=IMPORT if IMPORT.exists() else BACKEND / 'utils/jobs/xlsx2istsos/observations.py'
UTILS=UTILS if UTILS.exists() else BACKEND / 'api/app/utils/utils.py'


def extract(path,functions,assignments,namespace):
    tree=ast.parse(path.read_text())
    nodes=[node for node in tree.body if isinstance(node,ast.FunctionDef) and node.name in functions or isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id in assignments for t in node.targets)]
    exec(compile(ast.Module(body=nodes,type_ignores=[]),str(path),'exec'),namespace)
    return namespace


@unittest.skipUnless(BULK.exists() and IMPORT.exists(),'Readonly verified istSOS4 source mounts required')
class VerifiedContractTests(unittest.TestCase):
    def test_generated_exact_bulk_body_is_accepted_by_actual_backend_parser(self):
        parser=extract(BULK,['parse_payload'],['COMPONENTS'],{'BadRequest':ValueError})['parse_payload']
        w=fixture([15,15]);w.select(all=True);review(w,'accepted');prepare(w)
        page=w.bulk_page(group=0,limit=1)
        parsed=parser(json.loads(page['body']))
        self.assertEqual(parsed,[(1,[9007199254740993],{'resultQuality':[63]})])
        self.assertEqual(page['headers']['commit-message'],'Human accepted')
        with self.assertRaises(ValueError):parser([{'Datastream':{'@iot.id':1},'components':['@iot.id','phenomenonTime'],'dataArray':[[1,'2025-01-01']]}])

    @unittest.skipUnless(UTILS.exists(), 'Readonly istSOS4 coercion source required')
    def test_float8_payloads_pass_actual_backend_coercion(self):
        namespace=extract(UTILS,['coerce_result','get_result_type_and_column'],[],{'math':math,'BadRequest':ValueError})
        ns=extract(BULK,['parse_payload','convert_values'],['COMPONENTS','COLUMN_TYPES'],{**namespace,'json':json})
        self.assertEqual(ns['COLUMN_TYPES']['resultNumber'],'float8')
        for token in ('1.0000000000000002220446049250313','5e-324','1.7976931348623157e308'):
            with self.subTest(token=token):
                w=fixture([15],values=[1e-200]);w.select(all=True)
                w.options['primary']={'observationType':'OM_Measurement'}
                if token == '5e-324':
                    apply(w,'calibrate',{'a':'5e-124','b':'0'})
                else:
                    apply(w,'set',{'value':token})
                prepare(w)
                payload=json.loads(w.bulk_page(group=0)['body'])
                _, ids, values=ns['parse_payload'](payload)[0]
                self.assertEqual(ids,[9007199254740993])
                columns=ns['convert_values'](values,'OM_Measurement')
                self.assertEqual(columns['resultNumber'][0].hex(),float(token).hex())
        for unsupported in (None,math.nan,math.inf):
            with self.assertRaises(ValueError):
                ns['convert_values']({'result':[unsupported]},'OM_Measurement')
        self.assertEqual(ns['convert_values']({'resultQuality':[63]},None),{'resultQuality':['63']})

    def test_primary_worksheet_columns_and_precision_pass_actual_import_reader(self):
        ns=extract(IMPORT,['parse_filename','parse_time','read_sheet'],['COLUMNS','FILENAME'],{'json':json,'re':re,'datetime':datetime,'Path':Path,'pd':pd})
        w=fixture([15]);w.select(all=True);review(w,'accepted');prepare(w)
        page=w.export_page(mode='complete');metadata=w.export_metadata(mode='complete')
        frame=pd.DataFrame(page['rows'],columns=['time','result','resultQuality','commitMessage','observationId','resultJSON','resultQualityJSON'])
        thing,end=ns['parse_filename'](metadata['filename'])
        self.assertEqual(thing,'Station')
        rows=ns['read_sheet'](metadata['sheetName'],frame,end)
        self.assertEqual(rows[0][1],'1');self.assertEqual(rows[0][2],'63')
        self.assertEqual(frame.observationId[0],'9007199254740993')
        # The legacy importer does not skip metadata sheets; this limit is explicit in UI/workbook/docs.
        with self.assertRaises(ValueError):ns['read_sheet']('Commit summary',pd.DataFrame([['Station',1]],columns=['Source','Datastream']),end)

if __name__=='__main__':unittest.main()
