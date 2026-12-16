/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
function fixture({
  repeat = false,
  holdQuality = false,
  holdQcQuality = false,
  failQc = false,
  failReference = false,
  frozen = false,
  failCorrection = false,
  holdCorrectionQuality = false,
} = {}) {
  const globals = new Map(),
    events = [],
    requests = [],
    classifications = [],
    operationPayloads = []
  let page = 0,
    releases = 0,
    context,
    windowCount = 0,
    qcStep = 0,
    commits = 0,
    aborts = 0,
    initializations = 0,
    packageLoads = 0
  const perScope = { history: 0, window: 0 },
    waiters = []
  const post = (event) => {
    events.push(event)
    if (
      event.type === 'quality-values' &&
      !holdQuality &&
      !(holdQcQuality && event.result[0]?.[0] === 2) &&
      !(holdCorrectionQuality && event.result[0]?.[0] === 3)
    )
      context.self.onmessage({
        data: {
          id: event.id,
          type: 'quality-decoded',
          payload: event.result.map(([code]) => [code, 'failed', {}]),
        },
      })
    for (const check of [...waiters]) check()
  }
  const pyodide = {
    globals,
    FS: { writeFile() {} },
    loadPackage: async () => {
      packageLoads++
    },
    runPythonAsync: async (code) => {
      const payload = JSON.parse(globals.get('request_json') || '{}')
      if (code.includes('workspace.ensure_editable')) {
        if (frozen) throw Error('Frozen upload')
        return 'null'
      }
      if (code.includes('workspace.upload_command'))
        return JSON.stringify({
          locked: true,
          phase: 'ready',
          received: payload,
        })
      if (code.includes('workspace.release')) {
        releases++
        return '{}'
      }
      if (code.includes('workspace.begin_commit_plan')) return '{"done":false}'
      if (code.includes('workspace.commit_plan_step'))
        return '{"done":true,"processed":2,"total":2}'
      if (code.includes('workspace.finish_commit_plan'))
        return '{"counts":{"total":2,"upload":1,"groups":1},"revision":1}'
      if (code.includes('workspace.abort_commit_plan')) return 'true'
      if (code.includes('workspace.commit_groups'))
        return '{"rows":[{"id":0,"message":"Human accepted","count":1}],"total":1}'
      if (code.includes('workspace.commit_operations'))
        return '{"rows":[],"total":0}'
      if (code.includes('workspace.export_metadata'))
        return JSON.stringify({
          filename: 'Station_20250101000100+0000.xlsx',
          sheetName: 'Temperature',
          summary: {
            primary: { id: '1', sourceId: 's', name: 'Temperature' },
            interval: ['2025-01-01', '2025-01-02'],
            counts: {
              total: 2,
              upload: 1,
              pending: 0,
              invalidMessages: 0,
              groups: 1,
            },
          },
        })
      if (code.includes('workspace.export_page'))
        return JSON.stringify({
          rows: [
            [
              '2025-01-01T00:00:00+0000',
              '1.234567890123456789',
              63,
              'Human accepted',
              '9007199254740993',
              '1.234567890123456789',
              '63',
            ],
          ],
          cursor: 2,
          done: true,
          processed: 2,
          total: 2,
        })
      if (code.includes('workspace.begin_reference'))
        return '{"start":"2025-01-01T00:00:00Z","end":"2025-01-02T00:00:00Z"}'
      if (code.includes('workspace.reference_append')) {
        if (failReference) throw Error('invalid reference page')
        assert.equal(globals.get('reference_page_text'), `page-${page}`)
        return JSON.stringify({
          count: page,
          next: page === 3 || repeat ? '?$skip=2' : null,
          qualityValues: [[4, '15']],
        })
      }
      if (code.includes('workspace.finish_reference'))
        return '[{"slot":"ref1","count":4}]'
      if (code.includes('workspace.abort_reference')) {
        operationPayloads.push({ operation: 'abort_reference' })
        return 'true'
      }
      if (code.includes('workspace.remove_reference')) return '[]'
      if (code.includes('workspace.configure')) return 'true'
      if (code.includes('workspace.append')) {
        assert.equal(globals.get('page_text'), `page-${page}`)
        const options = JSON.parse(globals.get('append_json'))
        const appended = Math.min(options.limit ?? 2, 2)
        if (options.scope === 'window') windowCount += appended
        return JSON.stringify({
          count: windowCount,
          appended,
          next: perScope[options.scope] === 1 || repeat ? '?$skip=2' : null,
          qualityValues: page === 1 ? [[1, '11']] : [],
        })
      }
      if (code.includes('workspace.classify_quality')) {
        classifications.push(payload)
        return 'true'
      }
      if (code.includes('workspace.finalize'))
        return JSON.stringify({ count: windowCount })
      if (code.includes('workspace.correction_preview')) {
        if (failCorrection) throw Error('invalid correction')
        return '{"affected":1}'
      }
      if (code.includes('workspace.drift_definition')) {
        assert.deepEqual(Object.keys(payload), ['parameters'])
        if (!payload.parameters.start) throw Error('ValueError: Choose a valid timestamp')
        return '{"seconds":"2","targets":3,"curve":[0,1]}'
      }
      if (code.includes('workspace.correction_quality_values'))
        return '[[3,"2"]]'
      if (code.includes('workspace.apply_correction'))
        operationPayloads.push({ operation: 'apply_correction', payload })
      if (code.includes('workspace.operation_message'))
        return '{"message":"Run stored QC checks"}'
      if (code.includes('workspace.persistence_page'))
        return '{"rows":[],"nextCursor":null,"revision":1}'
      if (code.includes('workspace.apply_correction'))
        return '{"affected":1,"revision":1}'
      if (code.includes('workspace.discard_correction')) return 'true'
      if (code.includes('workspace.navigate'))
        return JSON.stringify({ mode: payload.mode, range: [0, 1000] })
      if (code.includes('workspace.overview'))
        return JSON.stringify({
          total: 2,
          counts: { pass: 1, failed: 1 },
          received: payload,
        })
      if (code.includes('workspace.select'))
        return JSON.stringify({ count: 1, received: payload })
      if (code.includes('workspace.series')) return '{"points":[]}'
      if (code.includes('workspace.page')) return '{"rows":[]}'
      if (code.includes('workspace.begin_qc')) {
        operationPayloads.push({ operation: 'qc', payload })
        qcStep = 0
        return '{"done":false,"processed":0,"total":2}'
      }
      if (code.includes('workspace.qc_step')) {
        if (failQc) throw Error('scientific failure')
        qcStep++
        return JSON.stringify({
          done: qcStep === 2,
          processed: qcStep,
          total: 2,
        })
      }
      if (code.includes('workspace.qc_quality_values')) return '[[2,"15"]]'
      if (code.includes('workspace.commit_qc')) {
        commits++
        return '{"checked":4,"state":{}}'
      }
      if (code.includes('workspace.abort_qc')) {
        aborts++
        return 'true'
      }
    },
  }
  context = vm.createContext({
    URL,
    AbortController,
    setTimeout,
    importScripts(url) {
      if (String(url).includes('xlsx-library'))
        context.self.XLSX = require('xlsx')
    },
    loadPyodide: async () => {
      initializations++
      return pyodide
    },
    self: {
      location: {
        href: 'http://gui.test/experiments/pyodide-edit-qc/worker.js',
      },
      postMessage: post,
    },
    fetch: async (url, options) => {
      if (String(url).endsWith('manifest.json'))
        return { json: async () => ({ wheels: [] }) }
      if (String(url).endsWith('.py')) return { ok: true, text: async () => '' }
      const body = JSON.parse(options.body)
      requests.push(body)
      page++
      perScope[body.scope]++
      return { ok: true, text: async () => `page-${page}` }
    },
  })
  vm.runInContext(
    fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../public/experiments/pyodide-edit-qc/worker.js'
      ),
      'utf8'
    ),
    context
  )
  const send = (type, payload = {}, id = 1) =>
    context.self.onmessage({ data: { id, type, payload } })
  const wait = (type, predicate = () => true) =>
    new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(Error(`No ${type} response; ${JSON.stringify(events)}`)),
        3000
      )
      const check = () => {
        const event = events.find(
          (event) => event.type === type && predicate(event)
        )
        if (event) {
          clearTimeout(timeout)
          resolve(event)
        }
      }
      waiters.push(check)
      check()
    })
  const load = async (payload) => {
    send('load', {
      api: 'http://gui.test/api/qc/local/observations',
      selection: { sourceId: 's', datastreamId: '1' },
      ...payload,
    })
    return wait('loaded')
  }
  return {
    send,
    wait,
    load,
    events,
    requests,
    classifications,
    operationPayloads,
    globals,
    releases: () => releases,
    commits: () => commits,
    aborts: () => aborts,
    initializations: () => initializations,
    packageLoads: () => packageLoads,
  }
}
test('Worker follows all pages, classifies new quality and releases temporary Python globals', async () => {
  const app = fixture()
  assert.equal((await app.load()).result.count, 4)
  assert.equal(app.requests.length, 2)
  assert.equal(app.requests[1].next, '?$skip=2')
  assert.deepEqual(app.classifications, [
    { classifications: [[1, 'failed', {}]], staged: false },
  ])
  assert(!app.globals.has('page_text'))
  assert(!app.globals.has('request_json'))
  app.send('series', {}, 2)
  app.send('page', { offset: 0, limit: 25 }, 3)
  await app.wait('series')
  await app.wait('page')
  assert(!app.events.some((event) => event.type === 'error'))
})
test('bounded preceding history is loaded only once and excluded from the window count', async () => {
  const app = fixture()
  assert.equal((await app.load({ historySize: 3 })).result.count, 4)
  assert.deepEqual(
    app.requests.map((request) => request.scope),
    ['history', 'history', 'window', 'window']
  )
  assert.equal(app.requests[1].remaining, 1)
})
test('cancellation during loading classification discards partial data', async () => {
  const app = fixture({ holdQuality: true })
  app.send('load', {
    api: 'http://gui.test/api/qc/local/observations',
    selection: {},
  })
  await app.wait('quality-values')
  app.send('cancel')
  assert.match((await app.wait('error')).result, /cancelled/)
  assert(app.releases() >= 2)
  assert(!app.events.some((event) => event.type === 'loaded'))
})
test('repeated pagination never reports partial data as loaded', async () => {
  const app = fixture({ repeat: true })
  app.send('load', {
    api: 'http://gui.test/api/qc/local/observations',
    selection: {},
  })
  assert.match((await app.wait('error')).result, /Repeated SensorThings/)
  assert(!app.events.some((event) => event.type === 'loaded'))
})
test('QC commits only after staging/classification and never refetches observations', async () => {
  const app = fixture()
  await app.load()
  const requests = app.requests.length
  app.send('qc', { slots: [1], scope: 'all' }, 2)
  await app.wait('qc-complete')
  assert.equal(app.requests.length, requests)
  assert.equal(app.commits(), 1)
  assert.equal(app.classifications.at(-1).staged, true)
})
test('QC cancellation after a staged batch or during classification retains the loaded workspace', async () => {
  for (const phase of ['batch', 'classification']) {
    const app = fixture({ holdQcQuality: phase === 'classification' })
    await app.load()
    const releases = app.releases()
    app.send('qc', { slots: [1], scope: 'all' }, 2)
    if (phase === 'batch')
      await app.wait('qc-progress', (event) => event.result.processed === 1)
    else await app.wait('quality-values', (event) => event.result[0][0] === 2)
    app.send('cancel')
    await app.wait('qc-cancelled')
    assert.equal(app.commits(), 0)
    assert.equal(app.releases(), releases)
    assert.equal(app.aborts(), 1)
  }
})
test('scientific failure aborts staging and retains the loaded workspace', async () => {
  const app = fixture({ failQc: true })
  await app.load()
  const releases = app.releases()
  app.send('qc', { slots: [1], scope: 'selected' }, 2)
  assert.match((await app.wait('qc-error')).result, /scientific failure/)
  assert.equal(app.commits(), 0)
  assert.equal(app.releases(), releases)
  assert.equal(app.aborts(), 1)
})

test('classification failure after QC staging retains the loaded workspace', async () => {
  const app = fixture({ holdQcQuality: true })
  await app.load()
  const releases = app.releases()
  app.send('qc', { slots: [1], scope: 'all' }, 2)
  await app.wait('quality-values', (event) => event.result[0][0] === 2)
  app.send('quality-decoded', { error: 'classification failed' }, 2)
  assert.match((await app.wait('qc-error')).result, /classification failed/)
  assert.equal(app.commits(), 0)
  assert.equal(app.releases(), releases)
})

test('scope statistics and category selections stay in the loaded Python workspace', async () => {
  const app = fixture()
  await app.load()
  const fetched = app.requests.length
  const scope = { start: 1000, end: 2000 }
  app.send('overview', scope, 20)
  const overview = await app.wait('overview')
  assert.deepEqual(JSON.parse(JSON.stringify(overview.result.counts)), {
    pass: 1,
    failed: 1,
  })
  assert.deepEqual(JSON.parse(JSON.stringify(overview.result.received)), scope)
  app.send('select', { ...scope, category: 'failed' }, 21)
  const selected = await app.wait('select')
  assert.deepEqual(JSON.parse(JSON.stringify(selected.result.received)), {
    ...scope,
    category: 'failed',
  })
  assert.equal(app.requests.length, fetched)
})

test('correction previews, quality classification and apply reuse the workspace without retrieval', async () => {
  const app = fixture()
  await app.load()
  const fetched = app.requests.length
  app.send(
    'correction_preview',
    { operation: 'set', parameters: { value: '5' } },
    30
  )
  assert.equal((await app.wait('correction_preview')).result.affected, 1)
  app.send('apply_correction', {}, 31)
  assert.equal((await app.wait('apply_correction')).result.revision, 1)
  assert.equal(app.classifications.at(-1).staged, 'correction')
  assert.equal(app.requests.length, fetched)
  app.send('navigate', { mode: 'browse', action: 'first' }, 32)
  assert.equal((await app.wait('navigate')).result.mode, 'browse')
})
test('drift definition reports counts and recoverable errors without applying a correction', async () => {
  const app = fixture()
  await app.load()
  app.send(
    'drift_definition',
    { key: 'valid', parameters: { start: '2025-01-01T00:00:00Z' } },
    34
  )
  const { result } = await app.wait('drift_definition')
  assert.deepEqual(
    { ...result, curve: Array.from(result.curve) },
    { key: 'valid', seconds: '2', targets: 3, curve: [0, 1] }
  )
  app.send('drift_definition', { key: 'invalid', parameters: {} }, 35)
  const failure = await app.wait('drift_definition', (event) => event.id === 35)
  assert.equal(failure.result.key, 'invalid')
  assert.equal(failure.result.error, 'Choose a valid timestamp')
  assert.deepEqual(app.operationPayloads, [])
})

test('correction failure retains the loaded workspace and reports a recoverable error', async () => {
  const app = fixture({ failCorrection: true })
  await app.load()
  const released = app.releases()
  app.send('correction_preview', { operation: 'set' }, 40)
  const error = await app.wait('operation-error')
  assert.match(error.result.message, /invalid correction/)
  assert.equal(app.releases(), released)
})

test('cancelling correction classification prevents publication and retains the workspace', async () => {
  const app = fixture({ holdCorrectionQuality: true })
  await app.load()
  const released = app.releases()
  app.send(
    'correction_preview',
    { operation: 'set', parameters: { value: '5' } },
    50
  )
  await app.wait('correction_preview')
  app.send('apply_correction', {}, 51)
  await app.wait('quality-values', (event) => event.result[0][0] === 3)
  app.send('cancel')
  const error = await app.wait('operation-error')
  assert.match(error.result.message, /cancelled/)
  assert.equal(
    app.events.some((event) => event.type === 'apply_correction'),
    false
  )
  assert.equal(app.releases(), released)
})

test('commit-message requests and persistence projections stay read-only and apply forwards the chosen message', async () => {
  const app = fixture()
  await app.load()
  const fetched = app.requests.length
  app.send(
    'operation_message',
    { operation: 'qc', slots: [1], scope: 'all' },
    60
  )
  assert.equal(
    (await app.wait('operation_message')).result.message,
    'Run stored QC checks'
  )
  app.send(
    'correction_preview',
    { operation: 'set', parameters: { value: '5' } },
    61
  )
  await app.wait('correction_preview')
  app.send(
    'apply_correction',
    { commit_message: 'Maintenance offset reviewed' },
    62
  )
  await app.wait('apply_correction')
  assert.equal(
    app.operationPayloads[0].payload.commit_message,
    'Maintenance offset reviewed'
  )
  app.send(
    'qc',
    { slots: [1], scope: 'all', commit_message: 'QC revalidation explained' },
    63
  )
  await app.wait('qc-complete')
  assert.equal(
    app.operationPayloads[1].payload.commit_message,
    'QC revalidation explained'
  )
  app.send('persistence_page', { limit: 25 }, 64)
  assert.equal((await app.wait('persistence_page')).result.rows.length, 0)
  assert.equal(app.requests.length, fetched)
})

test('advanced correction commands and affected QC use Python without reloading observations', async () => {
  const app = fixture()
  await app.load()
  const fetched = app.requests.length
  for (const operation of ['interpolate', 'drift', 'missing', 'reject']) {
    app.send(
      'correction_preview',
      { operation, parameters: { max_gap_seconds: '3600' } },
      80
    )
    await app.wait('correction_preview')
    app.send('apply_correction', { commit_message: `Apply ${operation}` }, 81)
    await app.wait('apply_correction')
  }
  app.send(
    'qc',
    {
      slots: [1],
      scope: 'affected',
      commit_message: 'Revalidate affected checks',
    },
    82
  )
  await app.wait('qc-complete')
  assert.equal(app.operationPayloads.at(-1).payload.scope, 'affected')
  assert.equal(app.requests.length, fetched)
})

test('repeated QC reuses the initialized runtime and packages without fetching observations or projecting views mid-run', async () => {
  const app = fixture()
  await app.load()
  const fetched = app.requests.length
  for (const id of [101, 102]) {
    const start = app.events.length
    app.send(
      'qc',
      { slots: [1], scope: 'all', commit_message: 'Recheck stored quality' },
      id
    )
    await app.wait('qc-complete', (event) => event.id === id)
    assert.equal(app.requests.length, fetched)
    assert.equal(app.initializations(), 1)
    assert.equal(app.packageLoads(), 1)
    assert.equal(
      app.events
        .slice(start)
        .some((event) => ['series', 'page', 'overview'].includes(event.type)),
      false
    )
  }
})

test('reference loading reuses runtime, paginates within primary extent and keeps quality context separate', async () => {
  const f = fixture()
  await f.load()
  const initial = f.initializations(),
    packages = f.packageLoads(),
    releases = f.releases()
  const qualityContext = {
    constraints: [{ type: 'flagRange' }],
    mode: 'bitmask',
  }
  f.send(
    'reference_load',
    {
      slot: 'ref1',
      descriptor: { id: '2' },
      qualityContext,
      api: 'http://gui.test/api/qc/local/observations',
      selection: {
        sourceId: 'other',
        datastreamId: '2',
        token: 'reference-token',
      },
    },
    20
  )
  await f.wait('reference-loaded')
  assert.equal(f.requests.length, 4)
  for (const page of f.requests.slice(2)) {
    assert.equal(page.datastreamId, '2')
    assert.equal(page.token, 'reference-token')
    assert.equal(page.start, '2025-01-01T00:00:00Z')
    assert.equal(page.scope, 'window')
  }
  assert.equal(f.requests[3].next, '?$skip=2')
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(f.events.find((e) => e.qualityContext)?.qualityContext)
    ),
    qualityContext
  )
  assert.equal(f.initializations(), initial)
  assert.equal(f.packageLoads(), packages)
  assert.equal(f.releases(), releases)
  assert.equal(f.globals.has('reference_page_text'), false)
})
test('reference cancellation discards only staging and leaves primary workspace usable', async () => {
  const f = fixture()
  await f.load()
  const releases = f.releases()
  f.send(
    'reference_load',
    {
      slot: 'ref1',
      descriptor: { id: '2' },
      api: 'http://gui.test/api/qc/local/observations',
      selection: { sourceId: 's', datastreamId: '2' },
    },
    30
  )
  await f.wait('reference-progress')
  f.send('cancel')
  await f.wait('reference-cancelled')
  assert.equal(f.releases(), releases)
  assert.ok(f.operationPayloads.some((p) => p.operation === 'abort_reference'))
  assert.ok(!f.events.some((e) => e.type === 'reference-loaded'))
  f.send('series', {}, 31)
  await f.wait('series', (e) => e.id === 31)
})

test('failed reference ingestion aborts staging without releasing primary', async () => {
  const f = fixture({ failReference: true })
  await f.load()
  const releases = f.releases()
  f.send(
    'reference_load',
    {
      slot: 'ref1',
      descriptor: { id: '2' },
      api: 'http://gui.test/api/qc/local/observations',
      selection: { sourceId: 's', datastreamId: '2' },
    },
    40
  )
  const error = await f.wait('reference-error')
  assert.match(error.result, /invalid reference page/)
  assert.equal(f.releases(), releases)
  assert.ok(f.operationPayloads.some((p) => p.operation === 'abort_reference'))
  assert.ok(!f.events.some((e) => e.type === 'reference-loaded'))
  f.send('page', {}, 41)
  await f.wait('page', (e) => e.id === 41)
})

test('Review & Commit preparation uses the existing workspace and exports real lossless XLSX bytes', async () => {
  const f = fixture()
  await f.load()
  const requests = f.requests.length
  f.send('prepare_commit', {}, 60)
  await f.wait('commit-prepared')
  assert.ok(f.events.some((e) => e.type === 'commit-progress'))
  f.send('export', { mode: 'modified' }, 61)
  const exported = await f.wait('export-complete')
  const XLSX = require('xlsx'),
    book = XLSX.read(exported.result.bytes, { type: 'array' })
  assert.deepEqual(book.SheetNames, [
    'Temperature',
    'Commit summary',
    'Exact data notes',
  ])
  const rows = XLSX.utils.sheet_to_json(book.Sheets.Temperature, {
    header: 1,
    raw: true,
  })
  assert.deepEqual(rows[0], [
    'time',
    'result',
    'resultQuality',
    'commitMessage',
    'observationId',
    'resultJSON',
    'resultQualityJSON',
  ])
  assert.equal(rows[1][1], '1.234567890123456789')
  assert.equal(rows[1][4], '9007199254740993')
  assert.equal(rows[1][2], 63)
  assert.equal(rows[1][3], 'Human accepted')
  assert.equal(book.Sheets.Temperature.B2.t, 's')
  assert.equal(book.Sheets.Temperature.E2.t, 's')
  assert.equal(f.requests.length, requests)
  assert.equal(f.initializations(), 1)
})
test('cancelled commit preparation publishes no final plan and leaves the workspace open', async () => {
  const f = fixture()
  await f.load()
  const releases = f.releases()
  f.send('prepare_commit', {}, 70)
  await f.wait('commit-progress')
  f.send('cancel')
  await f.wait('commit-cancelled')
  assert.equal(f.releases(), releases)
  assert.ok(!f.events.some((e) => e.type === 'commit-prepared'))
  f.send('page', {}, 71)
  await f.wait('page', (e) => e.id === 71)
})
test('cancelled XLSX extraction suppresses download and does not release primary workspace', async () => {
  const f = fixture()
  await f.load()
  const releases = f.releases()
  f.send('export', { mode: 'complete' }, 80)
  await f.wait('export-progress')
  f.send('cancel')
  await f.wait('commit-cancelled')
  assert.ok(!f.events.some((e) => e.type === 'export-complete'))
  assert.equal(f.releases(), releases)
})

test('frozen uploads reject editing and replacement without releasing the primary workspace', async () => {
  const f = fixture({ frozen: true })
  await f.load()
  const releases = f.releases(),
    requests = f.requests.length
  f.send('upload_command', { action: 'status' }, 200)
  const state = await f.wait('upload_command')
  assert.equal(state.result.locked, true)
  f.send('load', {}, 201)
  await f.wait('operation-error', (event) => event.id === 201)
  f.send('release', {}, 202)
  await f.wait('operation-error', (event) => event.id === 202)
  assert.equal(f.releases(), releases)
  assert.equal(f.requests.length, requests)
})
