"""Full-workspace filtering against the actual shared TypeScript predicates."""
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'ui/public/experiments/pyodide-edit-qc'))
import pandas as pd
from workspace import Workspace


def classify(workspace, values, checks, mode='bitmask'):
    environment = {**os.environ, 'RESULT_QUALITY_CODES': '', 'RESULT_QUALITY_BITMASK_ENABLED': 'true'}
    result = subprocess.run(['node', str(ROOT / 'ui/features/qc-local/lib/classification-fixture.cjs')],
                            input=json.dumps({'values': values, 'constraints': checks, 'mode': mode}),
                            text=True, capture_output=True, check=True, env=environment)
    workspace.classify_quality(json.loads(result.stdout))


class FilterTests(unittest.TestCase):
    def setUp(self):
        self.workspace = Workspace()
        self.checks = [{'type': 'flagRange', 'min': 0, 'max': 10}]
        self.workspace.configure({'constraints': self.checks, 'qualityMode': 'bitmask'})
        # Rare failures and review states intentionally fall outside the first page.
        flags = [15] * 5000
        flags[3551], flags[3552], flags[3553], flags[3554], flags[3555] = 11, 47, 63, 3, None
        rows = [{'id': str(i), 'phenomenonTime': (pd.Timestamp('2025-01-01') + pd.Timedelta(minutes=i)).isoformat(),
                 'result': 5, 'resultQuality': flag} for i, flag in enumerate(flags)]
        batch = self.workspace.append(json.dumps({'value': rows}))
        classify(self.workspace, [[0, 'null'], *batch['qualityValues']], self.checks)
        self.workspace.finalize()

    def test_filters_cover_all_rows_and_keep_chart_table_counters_in_sync(self):
        workspace = self.workspace
        state = workspace.filter('failed')['state']
        self.assertEqual(state['filteredCount'], 2)
        self.assertEqual(state['counts']['all'], 5000)
        self.assertEqual(state['selection']['count'], 2)
        self.assertEqual(workspace.page()['indices'], [3551, 3552])
        self.assertEqual(workspace.series()['visibleCount'], 5000)
        self.assertEqual(workspace.filter('passed')['state']['filteredCount'], 4995)
        self.assertEqual(workspace.filter('accepted')['state']['filteredCount'], 1)
        self.assertEqual(workspace.filter('rejected')['state']['filteredCount'], 1)
        self.assertEqual(workspace.filter('pending')['state']['filteredCount'], 2)
        self.assertEqual(workspace.filter('changed')['state']['filteredCount'], 0)
        self.assertEqual(workspace.page()['rows'], [])
        self.assertEqual(workspace.series()['visibleCount'], 5000)
        self.assertEqual(workspace.filter('not_reviewed')['state']['filteredCount'], 4998)

    def test_table_filter_preserves_selection_chart_and_global_quality_summary(self):
        workspace = self.workspace
        workspace.select(keys=['4500', '2', '100'])
        self.assertEqual(workspace.page(0, 5)['indices'], [2, 100, 4500, 0, 1])
        before = workspace.state()['qualityCounts']
        workspace.filter('failed', select_matches=False)
        self.assertEqual(workspace.selection_summary()['count'], 3)
        self.assertEqual(workspace.page()['indices'], [3551, 3552])
        self.assertEqual(workspace.state()['qualityCounts'], before)
        self.assertEqual(sum(before.values()), 5000)
        start = float(workspace.times[4000] / 1e6)
        end = float(workspace.times[4002] / 1e6)
        self.assertEqual(workspace.select(start=start, end=end)['count'], 3)
        self.assertEqual(workspace.series(start, end)['visibleCount'], 3)

    def test_select_all_filtered_temporal_and_individual_selection_never_depend_on_table_page(self):
        workspace = self.workspace
        workspace.filter('failed')
        self.assertEqual(workspace.select(all=True)['count'], 5000)
        self.assertEqual(workspace.select(filtered=True)['count'], 2)
        workspace.filter('all', select_matches=False)
        self.assertEqual(workspace.select(keys=['4500'])['count'], 1)
        self.assertEqual(workspace.select(add=['4999'])['count'], 2)
        self.assertEqual(workspace.select(remove=['4500'])['count'], 1)
        start = float(workspace.times[4000] / 1e6)
        end = float(workspace.times[4500] / 1e6)
        self.assertEqual(workspace.select(start=start, end=end)['count'], 501)
        self.assertEqual(workspace.filter('selected')['state']['filteredCount'], 501)
        self.assertEqual(workspace.select(keys=[])['count'], 0)
        self.assertEqual(workspace.page()['total'], 0)

    def test_focused_selection_opens_its_chronological_page_without_reordering_rows(self):
        workspace = self.workspace
        selected = workspace.select(keys=['3552'], focus=True)
        self.assertEqual((selected['focus'], selected['offset']), ('3552', 3552))
        page = workspace.page(limit=100, focus=True)
        self.assertEqual(page['offset'], 3500)
        self.assertEqual(page['indices'], list(range(3500, 3600)))
        self.assertEqual(page['selected'], ['3552'])
        self.assertEqual(workspace.page(offset=3600)['indices'][0], 3600)

        workspace.filter('failed', select_matches=False)
        workspace.inspection_context(enabled=True)
        timestamp = lambda i: float(workspace.times[i] / 1e6)
        workspace.series(timestamp(0), timestamp(999))
        selected = workspace.select(start=timestamp(4075), end=timestamp(4200), focus=True)
        self.assertEqual((selected['focus'], selected['count']), ('4075', 126))
        self.assertEqual(selected['state']['activeFilter'], 'all')
        page = workspace.page(limit=100, focus=True)
        self.assertEqual(page['offset'], 4000)
        self.assertEqual(page['indices'], list(range(4000, 4100)))
        self.assertEqual(page['selected'], [str(i) for i in range(4075, 4100)])

    def test_quality_scope_counts_and_category_selection_are_independent_of_filter(self):
        workspace = self.workspace
        workspace.select(keys=['4500'])
        workspace.filter('passed', select_matches=False)
        full = workspace.overview()
        self.assertEqual(full['total'], 5000)
        self.assertEqual(full['counts']['pass'], 4995)
        self.assertEqual(sum(full['counts'].values()), 5000)
        start, end = (float(workspace.times[i] / 1e6) for i in (3551, 3555))
        visible = workspace.overview(start, end)
        self.assertEqual(visible['total'], 5)
        self.assertEqual(visible['counts'].get('pass', 0), 0)
        self.assertEqual(workspace.selection_summary()['count'], 1)
        self.assertEqual(workspace.page()['indices'][0], 4500)
        selected = workspace.select(category='failed', start=start, end=end)
        self.assertEqual(selected['count'], visible['counts']['failed'])
        self.assertEqual(selected['count'], 1)
        self.assertEqual(selected['state']['activeFilter'], 'passed')
        self.assertEqual(selected['state']['filteredCount'], 4995)
        self.assertEqual(workspace.series()['visibleCount'], 5000)
        workspace.filter('all', select_matches=False)
        self.assertEqual(workspace.page()['indices'][0], 3551)
        workspace.select(category='pass', start=start, end=end)
        self.assertEqual(workspace.selection_summary()['count'], 0)
        workspace.select(category='pass')
        self.assertEqual(workspace.selection_summary()['count'], 4995)
        with self.assertRaises(ValueError): workspace.select(category='invalid')

    def test_changed_shortcut_and_empty_scope_preserve_quality_semantics(self):
        workspace = self.workspace
        workspace.current_quality[4001] = workspace.quality[3551]
        workspace._predicate_cache = None
        self.assertEqual(workspace.overview()['changed'], 1)
        self.assertEqual(workspace.select(category='changed')['count'], 1)
        self.assertEqual(workspace.page()['indices'][0], 4001)
        start = float(workspace.times[0] / 1e6)
        self.assertEqual(workspace.overview(start - 60000, start - 1)['total'], 0)
        self.assertEqual(workspace.select(category='changed', start=start - 60000, end=start - 1)['count'], 0)
        workspace.stale[4001] = 2
        workspace.qualityInfo[int(workspace.current_quality[4001])]['staleLabel'] = 'stale'
        self.assertEqual(workspace.overview()['counts']['stale'], 1)
        self.assertEqual(workspace.select(category='stale')['count'], 1)

    def test_four_primary_categories_reuse_shared_bitmask_classification(self):
        workspace = Workspace()
        checks = [{'type': 'flagRange', 'min': 0, 'max': 10}]
        workspace.configure({'constraints': checks, 'qualityMode': 'bitmask'})
        batch = workspace.append(json.dumps({'value': [
            {'id': str(i), 'phenomenonTime': f'2025-01-01T00:0{i}:00Z', 'result': i, 'resultQuality': flag}
            for i, flag in enumerate([0, 3, 15, 11])]}))
        classify(workspace, batch['qualityValues'], checks)
        workspace.finalize()
        self.assertEqual(workspace.overview()['counts'], {'missing': 1, 'partial': 1, 'pass': 1, 'failed': 1})
        for index, category in enumerate(['missing', 'partial', 'pass', 'failed']):
            self.assertEqual(workspace.select(category=category)['count'], 1)
            self.assertEqual(workspace.page()['indices'][0], index)
            self.assertEqual(workspace.series()['visibleCount'], 4)

    def test_scoped_conditions_snapshot_draft_values_without_changing_the_filter(self):
        from test_corrections import apply
        from test_local_qc import finish

        workspace = Workspace()
        workspace.configure({'constraints': self.checks, 'qualityMode': 'bitmask', 'runnableSlots': [1]})
        flags = [11, 3, 15, 11, 15, 15, 11]
        batch = workspace.append(json.dumps({'value': [
            {'id': str(i), 'phenomenonTime': f'2025-01-01T00:0{i}:00Z',
             'result': None if i == 4 else 5, 'resultQuality': flag}
            for i, flag in enumerate(flags)]}))
        classify(workspace, batch['qualityValues'], self.checks)
        workspace.finalize()
        stamp = lambda i: float(workspace.times[i] / 1e6)
        scope = {'start': stamp(1), 'end': stamp(5)}
        workspace.filter('passed', select_matches=False)
        for condition, expected in {
            'all': [1, 2, 3, 4, 5],
            'failed': [3],
            'partial': [1],
            'failed_partial': [1, 3],
            'pass': [2, 4, 5],
            'no_data': [4],
            'modified': [],
        }.items():
            state = workspace.select(category=condition, **scope)['state']
            self.assertEqual(workspace.selected.nonzero()[0].tolist(), expected)
            self.assertEqual(state['activeFilter'], 'passed')
            self.assertEqual(workspace.revision, 0)
        workspace.select(category='partial', **scope)
        workspace.begin_qc([1], 'selected')
        finish(workspace)
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), [1])
        apply(workspace, 'offset', {'b': '1'})
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), [1])
        self.assertEqual(workspace.select(category='modified', **scope)['count'], 1)
        self.assertEqual(workspace.select(category='pending', **scope)['count'], 1)
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), [1])

    def test_manual_selection_modifiers_preserve_offscreen_rows_and_deduplicate_keys(self):
        workspace = self.workspace
        stamp = lambda i: float(workspace.times[i] / 1e6)
        workspace.select(keys=['2', '4900'])
        workspace.select(start=stamp(10), end=stamp(12), interval_mode='add')
        workspace.select(start=stamp(11), end=stamp(20), interval_mode='remove')
        workspace.select(toggle=['10', '10', '30'])
        workspace.select(range_anchor={'anchor': '41', 'target': '39'})
        expected = [2, 30, 39, 40, 41, 4900]
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), expected)
        workspace.inspection_context(enabled=True)
        workspace.series(stamp(100), stamp(110))
        workspace.filter('failed', select_matches=False)
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), expected)
        workspace.select(start=stamp(100), end=stamp(102))
        self.assertEqual(workspace.selected.nonzero()[0].tolist(), [100, 101, 102])
        self.assertEqual(workspace.revision, 0)
        self.assertEqual(workspace.provenance, [])

    def test_history_is_retained_for_science_but_not_visible_or_selectable(self):
        workspace = Workspace()
        batch = workspace.append('{"value":[{"id":"context","phenomenonTime":"2024-12-31T23:59:00Z","result":2}]}', scope='history')
        self.assertEqual(batch['count'], 0)
        workspace.append('{"value":[{"id":"target","phenomenonTime":"2025-01-01T00:00:00Z","result":3}]}')
        self.assertEqual(workspace.finalize()['count'], 1)
        self.assertEqual(workspace.page()['indices'], [1])
        self.assertEqual(workspace.select(all=True)['count'], 1)
        with self.assertRaises(ValueError): workspace.select(keys=['0'])
        self.assertEqual(workspace.values.tolist(), [2, 3])


if __name__ == '__main__':
    unittest.main()
