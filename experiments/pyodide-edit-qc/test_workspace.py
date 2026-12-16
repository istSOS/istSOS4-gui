"""Small correctness fixtures, no synthetic QC benchmarking."""
import importlib.util
import json
import sys
sys.dont_write_bytecode = True
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('workspace', Path(__file__).resolve().parents[2] / 'ui/public/experiments/pyodide-edit-qc/workspace.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
Workspace = module.Workspace


class WorkspaceTests(unittest.TestCase):
    def test_exact_fields_and_timestamp_semantics(self):
        w = Workspace()
        rows = [
            {'id': 9007199254740993, 'phenomenonTime': '2025-01-01T00:00:00+01:00/2025-01-01T00:01:00+01:00', 'result': None, 'resultQuality': {'mask': 9007199254740995}},
            {'@iot.id': 'station/α', 'phenomenonTime': '2024-12-31T23:02:00', 'result': 10**100},
            {'id': 'bad-time', 'phenomenonTime': 'bad', 'result': {'code': 'missing'}, 'resultQuality': []},
            {'id': 'duplicate', 'phenomenonTime': '2024-12-31T23:02:00Z', 'result': False},
        ]
        w.append(json.dumps({'value': rows[:2], '@iot.nextLink': '?page=2'}))
        w.append(json.dumps({'value': rows[2:]}))
        meta = w.finalize()
        self.assertEqual(meta['count'], 4)
        self.assertEqual(meta['invalidTimestamps'], 1)
        self.assertEqual(meta['nonNumericalOrMissing'], 3)
        exact = w.page()['rows']
        self.assertEqual([{k: json.loads(v) for k, v in row.items()} for row in exact], [rows[i] for i in [0, 1, 3, 2]])
        self.assertEqual(exact[0]['id'], '9007199254740993')
        self.assertEqual(w.series()['visibleCount'], 3)
        self.assertEqual(w.page(3, 1)['rows'][0]['id'], '"bad-time"')
        self.assertEqual(w.release()['storageBytes'], 0)
        self.assertEqual(w.metadata()['count'], 0)

    def test_m4_extrema_gaps_quality_and_exact_zoom(self):
        w = Workspace()
        from datetime import datetime, timedelta
        rows = [{'id': i, 'phenomenonTime': (datetime(2025, 1, 1) + timedelta(minutes=i)).isoformat(),
                 'result': 999 if i == 1701 else -999 if i == 1702 else None if i == 2000 else i % 9,
                 'resultQuality': 4 if i == 1800 else None} for i in range(5000)]
        for offset in range(0, len(rows), 1000):
            batch = w.append(json.dumps({'value': rows[offset:offset+1000]}))
            w.classify_quality([[code, 'failed'] for code, _ in batch['qualityValues']])
        meta = w.finalize()
        view = w.series()
        self.assertFalse(view['exact'])
        self.assertLessEqual(len(view['points']), 4700)
        self.assertIn(999, [p[1] for p in view['points']])
        self.assertIn(-999, [p[1] for p in view['points']])
        self.assertIn(None, [p[1] for p in view['points']])
        self.assertEqual(sum(bucket[2].get('failed', 0) for bucket in view['qualityBuckets']), 1)
        zoom = w.series(meta['extent'][0], meta['extent'][0] + 600000)
        self.assertTrue(zoom['exact'])
        self.assertEqual(len(zoom['points']), 11)

    def test_unordered_duplicate_and_inferred_gap(self):
        w = Workspace()
        w.append(json.dumps({'value': [{'id': i, 'phenomenonTime': f'2025-01-01T00:{minute:02d}:00Z', 'result': i} for i, minute in enumerate([20, 0, 1, 2, 2, 3])]}))
        w.finalize()
        view = w.series()
        self.assertEqual(view['visibleCount'], 6)
        self.assertEqual(sum(p[1] is None for p in view['points']), 1)
        self.assertEqual(w.page()['rows'][0]['id'], '1')

    def test_exact_decimal_and_overflow_tokens(self):
        w = Workspace()
        w.append('{"value":[{"id":123456789012345678901,"phenomenonTime":"2025-01-01Z","result":1.234567890123456789012345,"resultQuality":1e400}]}')
        w.finalize()
        row = w.page()['rows'][0]
        self.assertEqual(row['result'], '1.234567890123456789012345')
        self.assertEqual(row['resultQuality'], '1e400')
        w.release()
        with self.assertRaises(ValueError):
            w.append('{"value":[{"result":NaN}]}')

    def test_5000_row_page_and_python_owned_selection(self):
        w = Workspace()
        from datetime import datetime, timedelta
        rows = [{'@iot.id': str(i), 'phenomenonTime': (datetime(2025, 1, 1) + timedelta(minutes=i)).isoformat(), 'result': i} for i in range(5000)]
        batch = w.append(json.dumps({'value': rows, '@iot.nextLink': '?$skip=5000'}))
        self.assertEqual(batch['count'], 5000)
        self.assertEqual(batch['next'], '?$skip=5000')
        meta = w.finalize()
        selected = w.select(start=meta['extent'][0], end=meta['extent'][1])
        self.assertEqual(selected['count'], 5000)
        self.assertEqual(len(w.page(4975, 25)['selected']), 25)
        selected = w.select(remove=['4999'])
        self.assertEqual(selected['count'], 4999)
        self.assertEqual(len(w.page(4975, 25)['selected']), 24)
        self.assertEqual(w.select(keys=['4500'])['offset'], 0)
        self.assertEqual(w.page(0, 3)['indices'], [4500, 0, 1])
        self.assertEqual(w.select(keys=[])['count'], 0)
        with self.assertRaises(ValueError): w.select(keys=['5000'])
        w.release()
        self.assertFalse(hasattr(w, 'selected'))

    def test_independent_quality_classification_and_missing_sentinels(self):
        w = Workspace()
        w.configure({'missingValues': [-999]})
        from datetime import datetime, timedelta
        rows = [{'id': i, 'phenomenonTime': (datetime(2025, 1, 1) + timedelta(minutes=i)).isoformat(), 'result': 1, 'resultQuality': 15 if i != 151 else 11} for i in range(300)]
        rows[4]['result'] = -999
        batch = w.append(json.dumps({'value': rows}))
        w.classify_quality([[code, 'failed' if token == '11' else 'pass'] for code, token in batch['qualityValues']])
        self.assertEqual(w.finalize()['nonNumericalOrMissing'], 1)
        view = w.series(budget=100)
        self.assertNotIn(151, [row[0] for row in view['observations']])
        self.assertEqual(sum(bucket[2].get('failed', 0) for bucket in view['qualityBuckets']), 1)
        self.assertEqual(sum(sum(bucket[2].values()) for bucket in view['qualityBuckets']), 300)
        w.select(keys=['151'])
        self.assertEqual(w.page(0, 2)['selected'], ['151'])
        selected_view = w.series(budget=100)
        self.assertIn(151, [row[0] for row in selected_view['observations']])
        self.assertLessEqual(len(selected_view['points']), 120)
        self.assertEqual(w.state()['qualityCounts'], {'pass': 299, 'failed': 1})

    def test_validation_empty_and_lifecycle(self):
        w = Workspace()
        with self.assertRaises(ValueError): w.append('{"value":null}')
        with self.assertRaises(ValueError): w.append(json.dumps({'value': [{}] * 5001}))
        self.assertEqual(w.finalize()['extent'], None)
        self.assertEqual(w.series()['points'], [])
        with self.assertRaises(ValueError): w.append('{"value":[]}')
        with self.assertRaises(ValueError): w.finalize()
        with self.assertRaises(ValueError): w.page(-1)
        w.release()
        w.append('{"value":[]}')
        self.assertEqual(w.finalize()['count'], 0)


if __name__ == '__main__':
    unittest.main()
