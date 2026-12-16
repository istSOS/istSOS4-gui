"""Independent acceptance of saved desktop events, complete coverage and memory trends."""
import json
from pathlib import Path
import statistics

ROOT = Path(__file__).parent


def main():
    native = json.loads((ROOT / 'results/native-desktop.json').read_text())
    browser = json.loads((ROOT / 'results/browser-desktop.json').read_text())
    assert browser.get('passed'), 'Chrome run did not finish successfully'
    assert not any(e['stage'] == 'error' for e in browser['events'])
    size = native['rows']
    finished = []
    pending = []
    # The progress event follows each measured batch and carries its job identity.
    last_batch = None
    resumed_checks = 0
    for event in browser['events']:
        if event['stage'] == 'result' and event['detail']['operation'] in ('desktop-variance-batch', 'desktop-historical-batch'):
            last_batch = event['detail']
        elif event['stage'] == 'result' and event['detail']['operation'] == 'check:0':
            assert event['detail']['result'] == native['range']['result'], 'QC after cancellation differs from native'
            resumed_checks += 1
        elif event['stage'] == 'desktop-progress':
            info = event['detail']
            assert last_batch is not None
            part = last_batch['result']
            assert part['stop'] == info['processed']
            expected = native['varianceBatches'][info['batch']-1]['result'] if info['kind'] == 'variance' else native['historical'][info['window']]['batches'][info['batch']-1]
            assert part == expected, (info, part, expected)
            pending.append(last_batch)
            last_batch = None
        elif event['stage'] == 'cancelled':
            pending = []
        elif event['stage'] == 'desktop-result':
            result = event['detail']
            assert len(pending) == result['batches']
            end = 0
            for batch in pending:
                part = batch['result']
                assert part['start'] == end, 'Missing or duplicate targets'
                end = part['stop']
            assert end == size == result['rows']
            expected = native['varianceBatched'] if result['kind'] == 'variance' else native['historical'][result['window']]['result']
            assert result['result'] == expected
            if result['kind'] == 'historical':
                assert result['boundaries'] == native['historical'][result['window']]['boundaries']['result']
            finished.append({**result, 'maxBatchSeconds': max(e['seconds'] for e in pending),
                             'batchSecondsSum': sum(e['seconds'] for e in pending),
                             'maxWorkerTimerDelayMs': max(e['workerTimerDelayMs'] for e in pending),
                             'maxWasmAllocatedBytes': max(e['wasmAllocatedBytes'] for e in pending)})
            pending = []
    assert len(finished) == 8
    assert resumed_checks == 2, 'Missing QC checks after soft cancellation'
    assert len(browser['cancellation']) == 2
    for cancellation in browser['cancellation']:
        assert cancellation['datasetRetained'] and cancellation['partialResultsDiscarded']
        assert 0 < cancellation['lastProgress']['processed'] < size
    released = [s for s in browser['memory'] if s['phase'] == 'released']
    cycles = released[1:]
    assert len(released) == 6 and len(browser['memory']) == 16
    assert all(s['dataframeAccountedBytes'] == s['retainedQcArrayBytes'] == 0 for s in released)
    trends = {}
    metrics = {
        'wasmAllocatedBytes': lambda s: s['wasmAllocatedBytes'],
        'browserProcessRssSumBytes': lambda s: s['browserProcessRssSumBytes'],
        'rendererRssSumBytes': lambda s: s['rendererRssSumBytes'],
        'pageV8UsedBytes': lambda s: s['pageJsHeap']['usedSize'],
    }
    for name, read in metrics.items():
        values = [read(s) for s in cycles]
        trends[name] = {'releasedCycleValues': values, 'firstToLastBytes': values[-1]-values[0],
                        'initialReleasedBytes': read(released[0]), 'initialToLastBytes': values[-1]-read(released[0]),
                        'leastSquaresBytesPerCycle': statistics.linear_regression(range(1, 6), values).slope}
    report = {'equivalent': True, 'rows': size, 'jobs': finished, 'cancellation': browser['cancellation'],
              'releasedMemoryTrends': trends, 'memory': browser['memory'], 'metrics': browser['metrics'],
              'nativeVersions': native['versions'], 'browserVersions': next(e['detail'] for e in browser['events'] if e['stage'] == 'versions')}
    (ROOT / 'results/desktop-comparison.json').write_text(json.dumps(report, indent=2) + '\n')
    print('Desktop whole-array and per-batch equivalence passed')
    for job in finished:
        print(job['kind'], job['window'], job['cycle'], round(job['seconds'], 3), 's; max batch', round(job['maxBatchSeconds'], 3))
    print(json.dumps(trends, indent=2))


if __name__ == '__main__':
    main()
