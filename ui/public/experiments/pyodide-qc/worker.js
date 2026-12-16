/* Experimental wheels only. Production observations never enter this worker. */
const INDEX_URL = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/'
const ASSETS = new URL('./', self.location.href)
let pyodide
let busy = false
let equivalent = false
let datasetSize = null
let cancelRequested = false
let resumeSnapshot = null
let desktopReference = null
class Cancelled extends Error {}
const started = performance.now()
const report = (stage, detail) => self.postMessage({ stage, detail, elapsedMs: performance.now() - started })
const pause = () => new Promise((resolve) => setTimeout(resolve, 0))
const pythonJson = async (code) => JSON.parse(await pyodide.runPythonAsync(code))
const wasmBytes = () => pyodide._module.HEAPU8.buffer.byteLength

async function measured(operation, code) {
  const before = wasmBytes()
  const begin = performance.now()
  // Real worker timer delay: synchronous Python prevents messages/timers running.
  const timer = new Promise((resolve) => setTimeout(() => resolve(Math.max(0, performance.now() - begin - 50)), 50))
  let result
  try {
    result = await pythonJson(code)
  } finally {
    // Let the worker process messages between bounded operations.
    await pause()
  }
  const seconds = (performance.now() - begin) / 1000
  const workerTimerDelayMs = await timer
  report('result', { rows: datasetSize, operation, seconds, result,
    wasmAllocatedBeforeBytes: before, wasmAllocatedBytes: wasmBytes(), workerTimerDelayMs,
    ...await pythonJson('json.dumps(d.memory())') })
  return result
}

async function initialize(smokeOnly = false) {
  report('runtime', `Loading ${INDEX_URL}`)
  importScripts(`${INDEX_URL}pyodide.js`)
  pyodide = await loadPyodide({ indexURL: INDEX_URL })
  report('runtime-ready', { version: pyodide.version, wasmAllocatedBytes: wasmBytes() })
  report('dependencies', 'Loading scientific packages and isolated experimental wheels')
  await pyodide.loadPackage(['micropip', 'numpy', 'pandas', 'scipy', 'matplotlib', 'scikit-learn', 'pyarrow', 'pydantic'])
  const manifest = await (await fetch(new URL('manifest.json', ASSETS))).json()
  // Check artifact integrity before making the wheel available to Python.
  for (const item of manifest.wheels) {
    const bytes = new Uint8Array(await (await fetch(new URL(`wheels/${item.filename}`, ASSETS))).arrayBuffer())
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) => x.toString(16).padStart(2, '0')).join('')
    if (hash !== item.sha256) throw new Error(`Wheel hash mismatch: ${item.filename}`)
    pyodide.FS.writeFile(`/tmp/${item.filename}`, bytes)
  }
  pyodide.globals.set('wheel_paths', manifest.wheels.map((item) => `emfs:/tmp/${item.filename}`))
  await pyodide.runPythonAsync(`
import os, json
os.environ['MPLBACKEND'] = 'Agg'
import matplotlib
matplotlib.use('Agg', force=True)
import micropip
await micropip.install(wheel_paths.to_py())
from saqc import SaQC
`)
  report('success', 'Headless SaQC imported with resolved dependencies; upstream fastdtw fallback installed')
  for (const name of ['historical.py', 'engine.py', 'test_engine.py', 'benchmark.py', 'desktop.py']) {
    const response = await fetch(new URL(name, ASSETS), { cache: 'no-store' })
    if (!response.ok) throw new Error(`Cannot load ${name}: HTTP ${response.status}`)
    pyodide.FS.writeFile(`/home/pyodide/${name}`, await response.text())
  }
  await pyodide.runPythonAsync('import benchmark as b; import desktop as d')
  report('versions', await pythonJson('json.dumps(b.versions())'))
  const reference = await fetch(new URL('native-equivalence.json', ASSETS))
  if (!reference.ok) throw new Error('Native equivalence fixture missing. Run native_benchmark.py --equivalence-only first.')
  pyodide.globals.set('native_reference_json', await reference.text())
  if (smokeOnly) {
    report('smoke-start', '512 observations: all supported checks and one historical window, compared with native Python')
    const result = await measured('smoke', 'json.dumps(b.smoke(json.loads(native_reference_json)))')
    report('smoke-passed', result)
    // A smoke test must not unlock the full scientific/desktop benchmark gate.
    return
  }
  report('equivalence-start', 'Comparing every supported check, individual/batched historical buffers, service masks, missing values and DTW fixture against original native SaQC')
  const result = await measured('equivalence', `
actual = json.loads(json.dumps(b.equivalence()))
expected = json.loads(native_reference_json)['equivalence']
# The experimental local-version label is metadata, not a scientific result.
for suite in [actual, expected]:
    for service_preview in suite['service_previews']:
        service_preview.pop('engineVersion')
def differences(a, e, path=''):
    if isinstance(a, dict) and isinstance(e, dict):
        return [p for k in sorted(set(a) | set(e)) for p in differences(a.get(k), e.get(k), path + '/' + k)]
    if isinstance(a, list) and isinstance(e, list) and len(a) == len(e):
        return [p for i, (x, y) in enumerate(zip(a, e)) for p in differences(x, y, path + '/' + str(i))]
    return [] if a == e else [path]
diff = differences(actual, expected)
json.dumps({'equivalent': not diff, 'differences': diff[:30], 'checks': len(b.CHECKS), 'serviceTests': actual['service_tests'], 'historicalTargetsPerCheck': 512, 'numericQuantization': 1e-8, 'excludedMetadata': ['service_previews/*/engineVersion']})
`)
  if (!result.equivalent) throw new Error(`Scientific equivalence failed: ${result.differences.join(', ')}`)
  const gui = await pythonJson(`
q = SaQC(b.generate(32), scheme='float')
results = {}
for name in ['flagByClick', 'plot']:
    try:
        getattr(q, name)('result')
    except RuntimeError as error:
        results[name] = str(error)
    else:
        raise AssertionError(name + ' must fail explicitly with Agg')
json.dumps(results)
`)
  equivalent = true
  report('equivalence-passed', { ...result, unsupportedInteractiveOperations: gui })
}

async function benchmark(size, operation = 'all') {
  if (!equivalent) throw new Error('Compatibility and scientific equivalence must pass first')
  if (![20000, 52560, 525600, 1000000].includes(size)) throw new Error('Unsupported dataset size')
  if (size !== datasetSize || ['all', 'create'].includes(operation)) {
    datasetSize = size
    await measured('create', `json.dumps(b.create(${size}))`)
  }
  const operations = [...Array.from({ length: 7 }, (_, i) => `check:${i}`), 'correction', 'interpolation', 'downsample']
  if (operation !== 'all' && operation !== 'create' && operation !== 'historical' && operation !== 'repeat' && !operations.includes(operation)) throw new Error('Unsupported benchmark operation')
  for (const name of operations) {
    if (operation !== 'all' && operation !== name) continue
    report('progress', { rows: size, operation: name })
    await measured(name, `json.dumps(b.operation(${JSON.stringify(name)}), allow_nan=False)`)
  }
  if (operation === 'all' || operation === 'historical') {
    for (const window of ['30min', '6h']) {
      for (const start of [0, 128]) {
        report('progress', { rows: size, operation: `historical:${window}`, targetBatch: start / 128 + 1 })
        await measured(`historical:${window}:${start}`, `json.dumps(b.historical_batch(${JSON.stringify(window)}, ${start}, ${start + 128}))`)
      }
    }
  }
  if (operation === 'all' || operation === 'repeat') {
    for (let i = 0; i < 5; i++) await measured(`repeat:${i}`, 'json.dumps(b.operation("check:3"))')
  }
}

async function checkpoint() {
  await pause()
  if (cancelRequested) throw new Cancelled()
}

function assertEqual(actual, expected, label) {
  // Python dictionaries and JSON objects may have different insertion order.
  const canonical = (value) => value && typeof value === 'object'
    ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    : value
  if (JSON.stringify(canonical(actual)) !== JSON.stringify(canonical(expected))) throw new Error(`Native desktop equivalence failed: ${label}`)
}

async function desktopSetup() {
  if (!equivalent) throw new Error('Initial scientific equivalence must pass first')
  if (!desktopReference) {
    const response = await fetch(new URL('native-desktop.json', ASSETS), { cache: 'no-store' })
    if (!response.ok) throw new Error('Generate native-desktop.json with native_desktop.py first')
    desktopReference = await response.json()
    const fixture = await measured('desktop-halo-fixtures', 'json.dumps(d.fixtures())')
    assertEqual(fixture, desktopReference.fixtures.result, 'variance halo fixtures')
  }
  if (datasetSize !== 525600) {
    datasetSize = 525600
    const result = await measured('desktop-create', 'json.dumps(b.create(525600))')
    assertEqual(result, desktopReference.create.result, 'annual input')
  }
}

async function desktopBatches(kind, window = null, cycle = null) {
  const startedAt = performance.now()
  const { rows, batchSize } = await pythonJson(`json.dumps(d.begin(${JSON.stringify(kind)}))`)
  const reference = kind === 'variance' ? desktopReference.varianceBatches : desktopReference.historical[window].batches
  let batch = 0
  for (let start = 0; start < rows; start += batchSize) {
    await checkpoint()
    const stop = Math.min(rows, start + batchSize)
    const code = kind === 'variance' ? `d.variance_batch(${start}, ${stop})` : `d.historical_batch(${JSON.stringify(window)}, ${start}, ${stop})`
    const result = await measured(`desktop-${kind}-batch`, `json.dumps(${code})`)
    assertEqual(result, kind === 'variance' ? reference[batch].result : reference[batch], `${kind}/${window}/${start}`)
    batch++
    report('desktop-progress', { kind, window, cycle, processed: stop, total: rows, batch, batchSize, nativeEquivalent: true })
  }
  await checkpoint()
  const result = await pythonJson(`json.dumps(d.summary(${JSON.stringify(kind)}))`)
  assertEqual(result, kind === 'variance' ? desktopReference.varianceBatched : desktopReference.historical[window].result, `${kind} whole array`)
  let boundaries = null
  if (kind === 'historical') {
    boundaries = await measured(`desktop-boundaries:${window}`, `json.dumps(d.boundaries(${JSON.stringify(window)}))`)
    assertEqual(boundaries, desktopReference.historical[window].boundaries.result, `${window} independent boundaries`)
  }
  report('desktop-result', { kind, window, cycle, rows, batches: batch, seconds: (performance.now() - startedAt) / 1000, result, boundaries, nativeEquivalent: true })
}

async function memoryCheckpoint(cycle, phase, waitForMeasurement) {
  const accounting = await pythonJson('json.dumps(d.memory())')
  // The runner samples Chrome while Python is paused at this exact phase.
  const resumed = waitForMeasurement ? new Promise((resolve) => { resumeSnapshot = resolve }) : null
  report('memory-checkpoint', { cycle, phase, wasmAllocatedBytes: wasmBytes(), ...accounting })
  if (resumed) await resumed
  await checkpoint()
}

async function desktopRun(operation, waitForMeasurement = false) {
  await desktopSetup()
  if (operation === 'desktop-variance') await desktopBatches('variance')
  else if (operation === 'desktop-history') {
    for (const window of ['30min', '6h']) await desktopBatches('historical', window)
  } else if (operation === 'desktop-lifecycle') {
    await measured('desktop-release', 'json.dumps(d.release())')
    datasetSize = null
    await memoryCheckpoint(0, 'released', waitForMeasurement)
    for (let cycle = 1; cycle <= 5; cycle++) {
      datasetSize = 525600
      const created = await measured('desktop-create', 'json.dumps(b.create(525600))')
      assertEqual(created, desktopReference.create.result, `cycle ${cycle} input`)
      await memoryCheckpoint(cycle, 'loaded', waitForMeasurement)
      for (const [name, code] of [['range', 'check:0'], ['zscore', 'check:3']]) {
        const result = await measured(`desktop-cycle:${name}`, `json.dumps(b.operation(${JSON.stringify(code)}))`)
        assertEqual(result, desktopReference[name].result, `cycle ${cycle} ${name}`)
      }
      await desktopBatches('variance', null, cycle)
      await memoryCheckpoint(cycle, 'qc', waitForMeasurement)
      const released = await measured('desktop-release', 'json.dumps(d.release())')
      datasetSize = null
      if (released.dataframeAccountedBytes !== 0 || released.retainedQcArrayBytes !== 0) throw new Error('Release retained Python dataset/QC arrays')
      await memoryCheckpoint(cycle, 'released', waitForMeasurement)
    }
  } else throw new Error('Unknown desktop operation')
}

self.onmessage = async ({ data }) => {
  if (data?.type === 'ping') { self.postMessage({ stage: 'pong', sentAt: data.sentAt }); return }
  if (data?.type === 'cancel') {
    cancelRequested = true
    resumeSnapshot?.()
    resumeSnapshot = null
    return
  }
  if (data?.type === 'snapshot-continue') { resumeSnapshot?.(); resumeSnapshot = null; return }
  if (busy) { report('busy', 'Wait for completion or terminate the worker'); return }
  busy = true
  cancelRequested = false
  try {
    if (data === 'initialize' || data?.type === 'smoke') {
      if (pyodide) throw new Error('Reset the worker before initializing again')
      await initialize(data?.type === 'smoke')
    } else if (data?.type === 'benchmark') {
      if (data.operation?.startsWith('desktop-')) await desktopRun(data.operation, data.measureMemory)
      else if (data.operation === 'release') {
        await measured('release', 'json.dumps(d.release())')
        datasetSize = null
      } else await benchmark(data.size, data.operation)
    } else throw new Error('Unknown worker command')
  } catch (error) {
    if (error instanceof Cancelled) report('cancelled', { ...await pythonJson('json.dumps(d.abort())'), wasmAllocatedBytes: wasmBytes() })
    else report('error', String(error?.stack || error))
  } finally {
    busy = false
    report('complete', { equivalent, datasetSize })
  }
}
