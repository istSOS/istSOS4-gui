/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  Module = require('node:module'),
  path = require('node:path'),
  { test } = require('node:test'),
  ts = require('typescript')
const token = (role = 'editor', exp = Date.now() / 1000 + 3600) =>
  'fixture.' +
  Buffer.from(JSON.stringify({ role, exp })).toString('base64url') +
  '.fixture'
const filename = path.join(__dirname, 'localQcPersistence.ts'),
  m = new Module(filename, module)
m.filename = filename
m.paths = module.paths
m.require = (name) =>
  ({
    'next/headers': {
      cookies: async () => ({ get: () => ({ value: token() }) }),
    },
    '@/server/data-sources/config': {
      readDataSourcesConfigFile: async () => [
        {
          id: 's',
          apiRoot: 'https://source.test/v1.1',
          authorizationEnabled: true,
        },
        {
          id: 'secondary',
          apiRoot: 'https://secondary.test/v1.1',
          authorizationEnabled: true,
        },
      ],
      getPrimaryDataSource: (s) => s[0],
    },
    '@/services/fetch': {
      withAuthHeaders: (t, h) => ({ ...h, Authorization: `Bearer ${t}` }),
    },
  })[name] ?? Module.prototype.require.call(m, name)
m._compile(
  ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  filename
)
const send = m.exports.localQcPersistence
const base = { sourceId: 's', datastreamId: '142' }
const body =
  '[{"Datastream":{"@iot.id":142},"components":["@iot.id","result","resultQuality"],"dataArray":[[9007199254740993,1.2345678901234567,63]]}]'
test('forwards exact bulk JSON and shared header without numerical reserialization or redirect following', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://source.test/v1.1/BulkObservations')
    assert.equal(options.method, 'PATCH')
    assert.equal(options.body, body)
    assert.equal(options.headers['commit-message'], 'QC Range; Human accepted')
    assert.match(options.headers.Authorization, /^Bearer fixture\./)
    assert.equal(options.redirect, 'error')
    assert.equal(options.cache, 'no-store')
    return new Response(null, { status: 200 })
  })
  assert.deepEqual(
    await send({
      ...base,
      action: 'patch',
      body,
      message: 'QC Range; Human accepted',
    }),
    { status: 200, text: '' }
  )
})
test('fresh bounded reads include actual version metadata, stay on configured origin and retain the exact filter', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.origin, 'https://source.test')
    assert.equal(url.pathname, '/v1.1/Datastreams(142)/Observations')
    assert.equal(url.searchParams.get('$filter'), 'id eq 9007199254740993')
    assert.equal(url.searchParams.get('$top'), '100')
    assert.match(url.searchParams.get('$select'), /systemTimeValidity/)
    assert.match(url.searchParams.get('$expand'), /^Commit/)
    return new Response('{"value":[]}')
  })
  assert.equal(
    (
      await send({
        ...base,
        action: 'read',
        filter: 'id eq 9007199254740993',
        next: 'https://public.test/v1.1/Datastreams(142)/Observations?$skip=1',
      })
    ).status,
    200
  )
})
test('expired, read-only and QC-service credentials are rejected before any write', async (context) => {
  context.mock.method(globalThis, 'fetch', () => assert.fail('must not send'))
  for (const [t, status] of [
    [token('viewer'), 403],
    [token('qc'), 403],
    [token('editor', 1), 401],
    ['invalid', 401],
  ])
    assert.equal(
      (
        await send({
          ...base,
          action: 'patch',
          body,
          message: 'Human accepted',
          token: t,
        })
      ).status,
      status
    )
  assert.equal(
    (await send({ ...base, sourceId: 'secondary', action: 'metadata' })).status,
    401
  )
})
test('rejects foreign Datastreams, invalid headers, unsupported fields, and oversize requests before fetch', async (context) => {
  context.mock.method(globalThis, 'fetch', () => assert.fail('must not send'))
  for (const payload of [
    { body: body.replace('id":142', 'id":143') },
    { message: 'bad\nheader' },
    { message: 'x'.repeat(256) },
    { body: body.replace('resultQuality', 'phenomenonTime') },
    { body: 'x'.repeat(256 * 1024 + 1) },
  ])
    assert.ok(
      (
        await send({
          ...base,
          action: 'patch',
          body,
          message: 'Human accepted',
          ...payload,
        })
      ).status >= 400
    )
})
test('lost response is reported ambiguous and is never retried by the transport', async (context) => {
  let calls = 0
  context.mock.method(globalThis, 'fetch', async () => {
    calls++
    throw Error('connection lost after dispatch')
  })
  const result = await send({
    ...base,
    action: 'patch',
    body,
    message: 'Human accepted',
  })
  assert.equal(result.status, null)
  assert.match(result.error, /lost/)
  assert.equal(calls, 1)
})
