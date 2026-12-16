'use client'

import { useEffect, useRef, useState } from 'react'

type Result = { points?: [number, number | null][]; [key: string]: unknown }
type Detail = { operation?: string; rows?: number; seconds?: number; result?: Result; equivalent?: boolean; [key: string]: unknown }
type WorkerEvent = { stage: string; detail: Detail | string; elapsedMs: number }
const operations = [
  ['all', 'Run all benchmarks'], ['create', 'Create dataset'],
  ['check:0', 'Range'], ['check:1', 'Missing values'], ['check:2', 'Constants'],
  ['check:3', 'Z-score (standard)'], ['check:4', 'Z-score (modified)'],
  ['check:5', 'Jumps'], ['check:6', 'Variance'],
  ['historical', 'Historical windows'], ['correction', 'Bulk correction'],
  ['interpolation', 'Linear interpolation'], ['downsample', 'MinMax downsample'],
  ['repeat', 'Repeat QC five times'],
  ['desktop-variance', 'Annual variance in batches (native parity)'],
  ['desktop-history', 'Full annual history: 30min and 6h'],
  ['desktop-lifecycle', 'Five annual load / QC / release cycles'],
  ['release', 'Release Python data (keep runtime)'],
]

export default function PyodideQcExperiment() {
  const worker = useRef<Worker | null>(null)
  const [events, setEvents] = useState<WorkerEvent[]>([])
  const [running, setRunning] = useState(false)
  const [ready, setReady] = useState(false)
  const [size, setSize] = useState(20000)
  const [operation, setOperation] = useState('all')
  const [points, setPoints] = useState<[number, number | null][]>([])
  const [native, setNative] = useState<{ benchmarks?: { rows: number; events: { operation: string; seconds: number }[] }[] } | null>(null)
  const [nativeError, setNativeError] = useState('')
  useEffect(() => () => worker.current?.terminate(), [])

  function assetUrl(name: string) {
    return new URL(`${window.location.pathname.replace(/\/$/, '')}/${name}`, window.location.origin)
  }

  function initialize() {
    worker.current?.terminate()
    setEvents([])
    setPoints([])
    setReady(false)
    setRunning(true)
    worker.current = new Worker(assetUrl('worker.js'))
    worker.current.onmessage = ({ data }: MessageEvent<WorkerEvent>) => {
      if (data.stage === 'pong') return
      let event = data
      if (typeof data.detail === 'object' && data.detail.result?.points) {
        const { points: sample, ...summary } = data.detail.result
        setPoints(sample)
        event = { ...data, detail: { ...data.detail, result: summary } }
      }
      // History contains summaries only; the most recent downsample is stored once.
      setEvents((previous) => [...previous, event])
      if (data.stage === 'equivalence-passed') setReady(true)
      if (data.stage === 'result' && typeof data.detail === 'object' && ['release', 'desktop-release'].includes(data.detail.operation)) setPoints([])
      if (data.stage === 'complete') setRunning(false)
    }
    worker.current.onerror = (error) => {
      setEvents((previous) => [...previous, { stage: 'worker-error', detail: error.message, elapsedMs: 0 }])
      setReady(false)
      setRunning(false)
    }
    worker.current.postMessage('initialize')
    fetch(assetUrl('native-benchmark.json')).then((response) => {
      if (!response.ok) throw new Error('Native benchmark artifact unavailable; see README to generate it.')
      return response.json()
    }).then((value) => { setNative(value); setNativeError('') }).catch((error) => setNativeError(String(error)))
  }

  function cancel() {
    worker.current?.terminate()
    worker.current = null
    setReady(false)
    setRunning(false)
    setEvents((previous) => [...previous, { stage: 'cancelled', detail: 'Worker terminated; Python state discarded. Initialize again to continue.', elapsedMs: 0 }])
  }

  const finite = points.filter((point) => point[1] !== null)
  const minimum = finite.length ? Math.min(...finite.map((point) => point[1] as number)) : 0
  const maximum = finite.length ? Math.max(...finite.map((point) => point[1] as number)) : 1
  const graph = points.map(([x, y]) => y === null ? '' : `${((x - points[0][0]) / (points[points.length - 1][0] - points[0][0] || 1)) * 960},${180 - ((y - minimum) / (maximum - minimum || 1)) * 170}`).join(' ')
  const results = events.filter((event) => event.stage === 'result' && typeof event.detail === 'object')

  return (
    <main className="mx-auto max-w-6xl space-y-5 p-6">
      <h1 className="text-2xl font-bold">Pyodide / headless SaQC experiment</h1>
      <p>Pyodide 0.29.3 and experimental SaQC 2.7.0.post3+pyodide1. Scientific algorithms are unchanged. Synthetic data stays in Python.</p>
      <button className="rounded border px-4 py-2 disabled:opacity-50" disabled={running} onClick={() => window.location.assign(assetUrl('smoke.html'))}>Quick Chrome / Firefox test (512 observations)</button>
      <p>The first run downloads scientific packages, then checks equivalence against original native SaQC. This may take several minutes.</p>
      <div className="flex flex-wrap gap-4">
        <button className="rounded border px-4 py-2 disabled:opacity-50" disabled={running} onClick={initialize}>Initialize and verify equivalence</button>
        <button className="rounded border px-4 py-2" onClick={cancel}>Cancel / release worker</button>
        <button className="rounded border px-4 py-2 disabled:opacity-50" disabled={!ready || !running || !operation.startsWith('desktop-')} onClick={() => worker.current?.postMessage({ type: 'cancel' })}>Cancel at batch boundary (keep runtime)</button>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <label>Observations <select className="block rounded border p-2 text-black" value={size} disabled={running || operation.startsWith('desktop-')} onChange={(event) => setSize(Number(event.target.value))}>
          {[20000, 52560, 525600, 1000000].map((value) => <option key={value} value={value}>{value.toLocaleString()}{value === 1000000 ? ' (optional stress test)' : ''}</option>)}
        </select></label>
        <label>Operation <select className="block rounded border p-2 text-black" value={operation} disabled={running} onChange={(event) => {
          setOperation(event.target.value)
          if (event.target.value.startsWith('desktop-')) setSize(525600)
        }}>
          {operations.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button className="rounded border px-4 py-2 disabled:opacity-50" disabled={!ready || running} onClick={() => {
          setRunning(true)
          worker.current?.postMessage({ type: 'benchmark', size, operation })
        }}>Execute</button>
      </div>
      <p role="status">{running ? 'Running… Cancel remains available.' : ready ? 'Ready — equivalence passed.' : 'Initialize to begin.'}</p>
      <p>WASM bytes are allocated linear-memory capacity, not live Python heap. DataFrame bytes are pandas accounting; theoretical bytes cover only float64 values and int64 timestamps. Chrome heap/RSS measurements require the desktop runner. Historical windows uses representative targets; Full annual history evaluates all 525,600 observations. Desktop operations always use the annual size and may take several minutes.</p>
      {nativeError && <p>{nativeError}</p>}
      {results.length > 0 && <div className="overflow-auto"><table className="w-full text-left">
        <caption className="text-left">Measured operation wall times (including summaries), compared with recorded native results</caption>
        <thead><tr><th>Rows</th><th>Operation</th><th>Browser seconds</th><th>Native seconds</th></tr></thead>
        <tbody>{results.map((event, index) => {
          const detail = event.detail as Detail
          const reference = native?.benchmarks?.find((item) => item.rows === detail.rows)?.events.find((item) => item.operation === detail.operation)
          return <tr key={index}><td>{detail.rows?.toLocaleString() ?? 'Fixture'}</td><td>{detail.operation}</td><td>{detail.seconds?.toFixed(3)}</td><td>{reference?.seconds.toFixed(3) ?? '—'}</td></tr>
        })}</tbody>
      </table></div>}
      {finite.length > 0 && <figure><svg role="img" aria-label={`MinMax preview of ${points.length} points; missing buckets are omitted`} viewBox="0 0 960 190" className="w-full rounded border"><polyline points={graph} fill="none" stroke="currentColor" strokeWidth="1" /></svg><figcaption>Latest MinMax preview: {points.length} points. Lines connect retained observations; use summaries for missing values.</figcaption></figure>}
      <details open><summary>Progress, versions, memory, QC summaries and errors</summary>
        <ol aria-live="polite" className="space-y-3">
          {events.map((event, index) => <li className="rounded border p-3" key={index}>
            <strong>{event.stage}</strong> <span>({(event.elapsedMs / 1000).toFixed(2)} s since worker start)</span>
            <pre className="overflow-auto whitespace-pre-wrap text-sm">{typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail, null, 2)}</pre>
          </li>)}
        </ol>
      </details>
    </main>
  )
}
