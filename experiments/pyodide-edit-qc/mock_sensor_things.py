"""Deterministic transport fixture, NOT a scientific QC benchmark.
Run: python3 experiments/pyodide-edit-qc/mock_sensor_things.py [port=8766]
Configure a local GUI process with NEXT_PUBLIC_ISTSOS4_URL=http://127.0.0.1:8766/v1.1
"""
import json
import math
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlparse

COUNT = 525600
BASE = datetime(2025, 1, 1, tzinfo=timezone.utc)


def observation(i):
    stamp = BASE + timedelta(minutes=i)
    iso = stamp.isoformat().replace('+00:00', 'Z')
    if i % 1013 == 0:
        iso = (stamp - timedelta(seconds=30)).isoformat() + '/' + iso
    value = round(12 + 8 * math.sin(i / 83660) + 2 * math.sin(i / 229) + .15 * math.sin(i * 1.71), 5)
    if i % 10007 == 7:
        value += 35
    if i % 997 == 0 or 200000 <= i < 200060:
        value = None
    return {'id': f'station-A:{i}' if i % 2 else 9007199254740993 + i,
            'phenomenonTime': iso, 'result': value,
            'resultQuality': None if i % 3 else (4 if value is None else 0)}


def datastream():
    return {'id': 1, 'name': 'Mock annual temperature (525,600)',
            'phenomenonTime': '2025-01-01T00:00:00Z/2025-12-31T23:59:00Z',
            'unitOfMeasurement': {'symbol': '°C'}, 'Thing': {'name': 'Mock station'},
            'properties': {'samplingFrequency': 'PT1M', 'constraints': [{'type': 'flagRange', 'min': -20, 'max': 40}]},
            'Observations': [], 'ObservedProperty': {'id': 1, 'name': 'Temperature'},
            'Sensor': {'id': 1, 'name': 'Mock'}}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        if parsed.path == '/v1.1/Things':
            data = {'value': [{'id': 1, 'name': 'Mock station', 'Locations': [], 'Datastreams': [datastream()]}]}
        elif parsed.path == '/v1.1/Datastreams':
            data = {'value': [datastream()]}
        elif parsed.path == '/v1.1/Datastreams(1)':
            data = datastream()
        elif parsed.path == '/v1.1/Datastreams(1)/Observations':
            size = min(5000, max(1, int(query.get('$top', ['5000'])[0])))
            offset = int(query.get('$skip', ['0'])[0])
            bounds = re.findall(r'\d{4}-\d\d-\d\dT[\d:.]+Z', query.get('$filter', [''])[0])
            start, stop = 0, COUNT
            if len(bounds) == 2:
                end, begin = [datetime.fromisoformat(s.replace('Z', '+00:00')) for s in bounds]
                start = max(0, math.ceil((begin - BASE).total_seconds() / 60))
                stop = min(COUNT, math.floor((end - BASE).total_seconds() / 60) + 1)
            elif len(bounds) == 1:
                bound = datetime.fromisoformat(bounds[0].replace('Z', '+00:00'))
                if query.get('$filter', [''])[0].startswith('not'):
                    start = max(0, math.floor((bound - BASE).total_seconds() / 60) + 1)
                else:
                    stop = min(COUNT, max(0, math.ceil((bound - BASE).total_seconds() / 60)))
            stop = max(start, stop)
            positions = range(stop-1, start-1, -1) if query.get('$orderby', [''])[0].endswith('desc') else range(start, stop)
            current = positions[offset:offset+size]
            data = {'value': [observation(i) for i in current], '@iot.count': stop - start}
            if offset + len(current) < len(positions):
                next_query = {key: values[0] for key, values in query.items()}
                next_query['$skip'] = str(offset + size)
                data['@iot.nextLink'] = parsed.path + '?' + urlencode(next_query)
            # Enough network delay to make cancellation and progress observable.
            time.sleep(.002)
        else:
            data = {'value': []}
        encoded = json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    print(f'Mock SensorThings: http://127.0.0.1:{port}/v1.1', flush=True)
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
