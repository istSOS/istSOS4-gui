/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  Module = require('node:module'),
  path = require('node:path'),
  { test } = require('node:test'),
  ts = require('typescript')
const file = path.join(__dirname, 'persistence.ts'),
  m = new Module(file, module)
m.filename = file
m.paths = module.paths
m._compile(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  file
)
const { runPersistence } = m.exports
const state = (phase = 'ready', extra = {}) => ({
  locked: true,
  phase,
  initial: 2,
  confirmed: 0,
  reconciled: 0,
  remaining: 2,
  safe: 2,
  failed: 0,
  uncertain: 0,
  conflicts: 0,
  percentage: 0,
  groups: 1,
  completedGroups: 0,
  batch: 0,
  batches: 1,
  group: 1,
  message: 'Human accepted',
  prepared: 2,
  error: '',
  errors: [],
  ...extra,
})
const read = { filter: 'id eq 1 or id eq 2' }
const ready = {
  ready: true,
  body: 'exact-json-from-python',
  message: 'Human accepted',
  status: state('ready_to_send'),
}
const start = [
  ['begin', state('preparing')],
  ['validate_step', state()],
]
const first = [
  ['next', { read, nextCursor: 1, done: false, status: state('preflight') }],
  ['read_page', ready],
  ['sending', state('sending')],
]
function fixture(script, control = { stop: false }, transport) {
  const requests = [],
    commands = [],
    updates = []
  const rpc = async (action, payload) => {
    commands.push({ action, payload })
    const expected = script.shift()
    assert.ok(expected, `unexpected ${action}`)
    assert.equal(action, expected[0])
    return expected[1]
  }
  const http = async (payload) => {
    requests.push(payload)
    if (transport) return transport(payload)
    return {
      status: 200,
      text: payload.action === 'metadata' ? '{"@iot.id":1}' : '{"value":[]}',
    }
  }
  const run = (mode = 'start') =>
    runPersistence({
      mode,
      options: { allow_pending: false, acknowledge_race: true },
      rpc,
      http,
      control,
      onStatus: (s) => updates.push(s),
    })
  return { run, requests, commands, updates, script }
}
test('sequential orchestration requires preflight then PATCH then readback before confirmation', async () => {
  const settled = state('ready', {
    confirmed: 2,
    remaining: 0,
    safe: 0,
    percentage: 100,
  })
  const f = fixture([
    ...start,
    ...first,
    ['patch_result', { read, status: state('verifying') }],
    ['read_page', { status: settled }],
    [
      'next',
      {
        done: true,
        status: state('complete', { ...settled, phase: 'complete' }),
      },
    ],
    ['finish', { ...settled, phase: 'closed', locked: false }],
  ])
  const result = await f.run()
  assert.equal(result.confirmed, 2)
  assert.equal(result.locked, false)
  assert.deepEqual(
    f.requests.map((r) => r.action),
    ['metadata', 'read', 'patch', 'read']
  )
  assert.equal(f.requests[2].body, 'exact-json-from-python')
  assert.equal(f.requests[2].message, 'Human accepted')
  assert.equal(f.script.length, 0)
})
test('Stop lets current PATCH and readback finish and schedules no subsequent batch', async () => {
  const control = { stop: false },
    settled = state('ready', {
      confirmed: 1,
      remaining: 1,
      safe: 1,
      percentage: 50,
    })
  const f = fixture(
    [
      ...start,
      ...first,
      ['patch_result', { read, status: state('verifying') }],
      ['read_page', { status: settled }],
      ['stop', { ...settled, phase: 'paused' }],
    ],
    control,
    async (payload) => {
      if (payload.action === 'patch') control.stop = true
      return { status: 200, text: '{}' }
    }
  )
  const result = await f.run()
  assert.equal(result.confirmed, 1)
  assert.equal(result.remaining, 1)
  assert.deepEqual(
    f.requests.map((r) => r.action),
    ['metadata', 'read', 'patch', 'read']
  )
  assert.equal(f.script.length, 0)
})
test('lost PATCH response is sent once and is delegated to Python as uncertain', async () => {
  const uncertain = state('paused', { safe: 0, uncertain: 2 })
  const f = fixture(
    [...start, ...first, ['patch_result', { status: uncertain }]],
    undefined,
    async (payload) => {
      if (payload.action === 'patch') throw Error('lost response')
      return { status: 200, text: '{}' }
    }
  )
  assert.equal((await f.run()).uncertain, 2)
  assert.equal(f.requests.filter((r) => r.action === 'patch').length, 1)
  assert.equal(f.commands.at(-1).payload.status, null)
})
test('reconciliation performs only reads and does not retry still-uncertain observations', async () => {
  const uncertain = state('paused', {
    safe: 0,
    uncertain: 2,
    error: 'No proof of rollback',
  })
  const f = fixture([
    ['configure', state()],
    ['next', { read, nextCursor: 1, status: state('reconcile') }],
    ['read_page', { status: uncertain }],
    ['next', { done: true, status: uncertain }],
  ])
  assert.equal((await f.run('reconcile')).uncertain, 2)
  assert.deepEqual(
    f.requests.map((r) => r.action),
    ['metadata', 'read']
  )
  assert.equal(f.commands[1].payload.purpose, 'reconcile')
  assert.equal(f.commands[3].payload.cursor, 1)
})
test('expired authentication on preflight never dispatches PATCH', async () => {
  const f = fixture(
    [
      ...start,
      ['next', { read, nextCursor: 1, status: state('preflight') }],
      ['read_failed', state('paused', { error: 'HTTP 401' })],
    ],
    undefined,
    async (payload) => ({
      status: payload.action === 'read' ? 401 : 200,
      text: 'expired',
    })
  )
  const result = await f.run()
  assert.equal(result.confirmed, 0)
  assert.equal(result.uncertain, 0)
  assert.equal(
    f.requests.some((r) => r.action === 'patch'),
    false
  )
})
test('metadata failure publishes no upload progress and starts no session', async () => {
  const f = fixture([], undefined, async () => ({ status: 403, text: 'expired' }))
  await assert.rejects(f.run(), /403/)
  assert.deepEqual(f.commands, [])
  assert.deepEqual(f.updates, [])
})
