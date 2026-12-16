"""Read-only browsing and issue navigation, no synthetic performance runs."""
import json
import sys
import unittest
from pathlib import Path
import numpy as np
import pandas as pd
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'ui/public/experiments/pyodide-edit-qc'))
from workspace import Workspace

class NavigationTests(unittest.TestCase):
    def workspace(self):
        w=Workspace()
        batch=w.append(json.dumps({'value':[{'id':str(i),'phenomenonTime':(pd.Timestamp('2025-01-01')+pd.Timedelta(hours=i)).isoformat(),'result':i,'resultQuality':11 if i in (30,300) else 15} for i in range(1000)]}))
        w.classify_quality([[code,'failed' if token=='11' else 'pass',{'failed':token=='11','passed':token=='15'}] for code,token in batch['qualityValues']])
        w.finalize()
        return w

    def test_unrestricted_default_seven_days_overlap_edges_and_direct_date(self):
        w=self.workspace();w.select(keys=['400'])
        before=w.values.copy(),w.current_quality.copy(),w.selected.copy()
        first=w.navigate()
        self.assertEqual(first['range'][1]-first['range'][0],7*86400000)
        next_window=w.navigate(action='next',duration=86400000,overlap=6*3600000)
        self.assertEqual(next_window['range'][0]-first['range'][0],18*3600000)
        w.navigate(action='last',duration=3600000)
        self.assertEqual(w.navigation['range'][1],w.metadata()['extent'][1])
        w.navigate(action='first',duration=3600000)
        self.assertEqual(w.navigate(action='previous',duration=3600000)['position'],1)
        result=w.navigate(action='date',at=float(w.times[200]/1e6),duration=3600000)
        self.assertEqual(result['range'][0],float(w.times[200]/1e6))
        for actual,expected in zip((w.values,w.current_quality,w.selected),before): np.testing.assert_equal(actual,expected)
        with self.assertRaises(ValueError): w.navigate(duration=3600000,overlap=3600000)

    def test_issues_exact_focus_is_independent_of_selection_filter_and_pagination(self):
        w=self.workspace();w.select(keys=['400']);w.filter('passed',select_matches=False)
        first=w.navigate(mode='issues',category='failed',duration=3600000)
        self.assertEqual((first['focus'],first['total'],first['position']),('30',2,1))
        self.assertEqual(first['observation']['id'],'"30"')
        self.assertEqual(w.select(add=['30'])['count'],2)
        last=w.navigate(mode='issues',category='failed',action='next',duration=3600000)
        self.assertEqual(last['focus'],'300')
        self.assertEqual(w.active_filter,'passed')
        self.assertEqual(w.selection_summary()['count'],2)
        w.inspection_context(enabled=True)
        w.filter('all',select_matches=False)
        self.assertIn(300,w.page(limit=25,focus=True)['indices'])
        self.assertIn(300,[row[0] for row in w.series(*last['range'])['observations']])
        w.navigate(mode='issues',category='selected')
        w.select(add=['401'])
        self.assertEqual(w.state()['navigation']['total'],3)
        w.inspection_context(enabled=False)
        self.assertEqual(w.page()['total'],1000)

    def test_empty_issue_category_clears_focus_without_changing_selection_or_view(self):
        w=self.workspace()
        w.navigate(mode='issues',category='failed')
        previous=w.table_context
        result=w.navigate(mode='issues',category='selected')
        self.assertEqual(result['total'],0)
        self.assertIsNone(w.focus)
        self.assertEqual(w.table_context,previous)
        w.select(keys=['300'])
        self.assertEqual(w.state()['navigation']['total'],1)
        self.assertEqual(w.navigate(mode='issues',category='selected',action='next')['focus'],'300')
        w.navigate(mode='browse',action='next')
        self.assertEqual(w.selection_summary()['count'],1)

    def test_invalid_selection_does_not_clear_a_valid_selection_or_revision(self):
        w=self.workspace();w.select(keys=['30'])
        revision=w.selection_revision
        with self.assertRaises(ValueError): w.select(keys=['1001'])
        with self.assertRaises(ValueError): w.select(add=['301'],remove=['1001'])
        self.assertEqual(w.selection_summary()['count'],1)
        self.assertTrue(w.selected[30])
        self.assertEqual(w.selection_revision,revision)

    def test_table_context_tracks_browse_zoom_without_changing_filter_or_selection(self):
        w=self.workspace();w.select(keys=['450']);w.inspection_context(enabled=True)
        result=w.navigate(action='date',at=float(w.times[400]/1e6),duration=6*3600000)
        w.series(*result['range'])
        self.assertEqual(w.page()['total'],7)
        self.assertEqual(w.selection_summary()['count'],1)
        self.assertEqual(w.active_filter,'all')
        focused=w.focus_observation('402',duration=3600000)
        self.assertEqual(focused['focus'],'402')
        self.assertEqual(w.selection_summary()['count'],1)
        w.series()
        self.assertEqual(w.page()['total'],1000)

if __name__=='__main__':unittest.main()
