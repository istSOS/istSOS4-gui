"""Compare compact native/browser outputs and summarize measured benchmark results."""
import json
from pathlib import Path

ROOT = Path(__file__).parent


def main():
    browser = json.loads((ROOT / 'results/browser.json').read_text())
    native = json.loads((ROOT / 'results/native-benchmark.json').read_text())
    events = [event['detail'] for event in browser['events'] if event['stage'] == 'result' and event['detail']['rows'] is not None]
    equivalence = next(event['detail'] for event in browser['events'] if event['stage'] == 'equivalence-passed')
    differences = []
    summaries = []
    for batch in native['benchmarks']:
        size = batch['rows']
        measured = {event['operation']: event for event in events if event['rows'] == size}
        operations = []
        for original in batch['events']:
            name = original['operation']
            wasm = measured.get(name)
            if wasm is None:
                differences.append(f'{size}/{name}: missing browser result')
                continue
            result = {k: v for k, v in wasm['result'].items() if k != 'points'}
            if result != original['result']:
                differences.extend(f'{size}/{name}/{key}' for key in set(result) | set(original['result']) if result.get(key) != original['result'].get(key))
            operations.append({'operation': name, 'nativeSeconds': original['seconds'], 'browserSeconds': wasm['seconds'],
                               'wasmAllocatedBytes': wasm['wasmAllocatedBytes'], 'dataframeAccountedBytes': wasm['dataframeAccountedBytes'],
                               'theoreticalIndexAndValueBytes': wasm['theoreticalIndexAndValueBytes'],
                               'workerTimerDelayMs': wasm['workerTimerDelayMs'], 'nativePeakRssBytes': original['nativePeakRssBytes']})
        summaries.append({'rows': size, 'operations': operations})
    report = {'scientificEquivalence': equivalence, 'benchmarkResultsEquivalent': not differences, 'differences': sorted(differences),
              'browser': browser['browser'], 'browserVersions': next(event['detail'] for event in browser['events'] if event['stage'] == 'versions'),
              'nativeVersions': native['versions'], 'metrics': browser.get('metrics'), 'cancellation': browser.get('cancellation'), 'sizes': summaries}
    (ROOT / 'results/comparison.json').write_text(json.dumps(report, indent=2) + '\n')
    print('Benchmark outputs equivalent:', not differences)
    for batch in summaries:
        print('\nRows:', batch['rows'])
        for op in batch['operations']:
            print(f"{op['operation']:<24} native {op['nativeSeconds']:.3f}s browser {op['browserSeconds']:.3f}s WASM {op['wasmAllocatedBytes']/2**20:.1f}MiB")
    assert equivalence['equivalent'], 'Scientific fixture equivalence failed'
    assert not differences, differences


if __name__ == '__main__':
    main()
