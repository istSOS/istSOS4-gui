/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const { test } = require('node:test')
const ts = require('typescript')
const filename = `${__dirname}/route.ts`
const route = new Module(filename, module)
route.filename = filename
route.paths = module.paths
route.require = (name) => {
  if (name === '@/server/qcData')
    return {
      qcDatastream: (raw) => ({
        id: String(raw.id),
        constraints: raw.properties?.constraints ?? [],
        samplingFrequency: raw.properties?.samplingFrequency,
      }),
    }
  if (name === 'next/headers')
    return { cookies: async () => ({ get: () => ({ value: 'cookie-token' }) }) }
  if (name === '@/server/data-sources/config')
    return {
      readDataSourcesConfigFile: async () => [
        {
          id: 's',
          apiRoot: 'https://configured.test/v1.1',
          authorizationEnabled: true,
        },
      ],
      getPrimaryDataSource: (sources) => sources[0],
    }
  if (name === '@/lib/phenomenonTime')
    return {
      phenomenonTimeWindowFilter: (a, b) =>
        `phenomenonTime le ${b} and not (phenomenonTime lt ${a})`,
    }
  return Module.prototype.require.call(route, name)
}
route._compile(
  ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  filename
)
const call = (extra) =>
  route.exports.POST(
    new Request('http://gui.test/api/qc/local/observations', {
      method: 'POST',
      body: JSON.stringify({
        sourceId: 's',
        datastreamId: '1',
        start: '2025-01-01Z',
        end: '2026-01-01Z',
        ...extra,
      }),
    })
  )

test('forwards one raw bounded page and reuses primary-source cookie authentication', async (context) => {
  const raw = '{"value":[{"id":9007199254740993,"result":null}]}'
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://configured.test')
    assert.equal(
      url.searchParams.get('$select'),
      '@iot.id,phenomenonTime,result,resultQuality'
    )
    assert.equal(url.searchParams.get('$orderby'), 'phenomenonTime asc')
    assert.equal(
      url.searchParams.get('$filter'),
      'phenomenonTime le 2026-01-01T00:00:00.000Z and not (phenomenonTime lt 2025-01-01T00:00:00.000Z)'
    )
    assert.equal(url.searchParams.get('$top'), '5000')
    assert.equal(options.headers.Authorization, 'Bearer cookie-token')
    assert.equal(options.redirect, 'error')
    return new Response(raw)
  })
  const response = await call()
  assert.equal(response.status, 200)
  assert.equal(await response.text(), raw)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
})
test('pins advertised public pagination hosts and credentials to configured source', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'https://configured.test')
    assert.equal(
      url.searchParams.get('$select'),
      '@iot.id,phenomenonTime,result,resultQuality'
    )
    assert.equal(url.searchParams.get('$orderby'), 'phenomenonTime asc')
    assert.equal(
      url.searchParams.get('$filter'),
      'phenomenonTime le 2026-01-01T00:00:00.000Z and not (phenomenonTime lt 2025-01-01T00:00:00.000Z)'
    )
    assert.equal(url.searchParams.get('$top'), '5000')
    assert.equal(url.searchParams.get('$skip'), '1440')
    assert.equal(options.headers.Authorization, 'Bearer selected-token')
    return Response.json({ value: [] })
  })
  assert.equal(
    (
      await call({
        next: 'https://advertised.test/v1.1/Datastreams(1)/Observations?$skip=1440&$top=1&$select=result&$orderby=phenomenonTime%20desc',
        token: 'selected-token',
      })
    ).status,
    200
  )
})
test('rejects cross-collection pagination, unknown sources, invalid IDs and dates before fetch', async (context) => {
  context.mock.method(globalThis, 'fetch', () =>
    assert.fail('Unexpected upstream request')
  )
  for (const extra of [
    { next: '/v1.1/Users' },
    { next: '/v1.1/Datastreams(2)/Observations' },
    { sourceId: 'unknown' },
    { datastreamId: '1)/Users' },
    { start: 'invalid' },
  ])
    assert.notEqual((await call(extra)).status, 200)
})
test('propagates authentication failure and rejects oversized responses', async (context) => {
  context.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { status: 401 })
  )
  assert.equal((await call()).status, 401)
  context.mock.method(
    globalThis,
    'fetch',
    async () => new Response('x'.repeat(8 * 1024 * 1024 + 1))
  )
  assert.equal((await call()).status, 502)
})
test('encodes string Datastream keys so key characters cannot change the resource path', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(
      url.pathname,
      "/v1.1/Datastreams('station%2Fa%3Fb%23c')/Observations"
    )
    return Response.json({ value: [] })
  })
  assert.equal((await call({ datastreamId: "'station/a?b#c'" })).status, 200)
  const invalid = await route.exports.POST(
    new Request('http://gui.test', { method: 'POST', body: 'null' })
  )
  assert.equal(invalid.status, 400)
})

test('retrieves the same stored Datastream configuration before loading observations', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/v1.1/Datastreams(1)')
    assert.equal(url.searchParams.get('$expand'), 'Thing,ObservedProperty')
    assert.equal(options.headers.Authorization, 'Bearer cookie-token')
    return Response.json({
      id: 1,
      name: 'Temperature',
      observationType: 'OM_Measurement',
      unitOfMeasurement: { symbol: 'C', name: 'Celsius', definition: 'urn:C' },
      ObservedProperty: { '@iot.id': 3, definition: 'urn:temperature' },
      properties: {
        samplingFrequency: 'PT1M',
        constraints: [{ type: 'flagRange', min: 0, max: 10 }],
      },
    })
  })
  const response = await call({ action: 'datastream' })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(result.descriptor, {
    id: '1',
    sourceId: 's',
    name: 'Temperature',
    observationType: 'OM_Measurement',
    unit: { symbol: 'C', name: 'Celsius', definition: 'urn:C' },
    observedProperty: { id: '3', name: '', definition: 'urn:temperature' },
  })
  assert.deepEqual(result.datastream.constraints, [
    { type: 'flagRange', min: 0, max: 10 },
  ])
})
test('loads bounded preceding history only, retaining the configured origin and cutoff', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.searchParams.get('$top'), '49')
    assert.equal(url.searchParams.get('$orderby'), 'phenomenonTime desc')
    assert.equal(
      url.searchParams.get('$filter'),
      'phenomenonTime lt 2025-01-01T00:00:00.000Z'
    )
    return Response.json({ value: [] })
  })
  assert.equal((await call({ scope: 'history', remaining: 49 })).status, 200)
  assert.equal((await call({ scope: 'history', remaining: 20001 })).status, 400)
})

test('keeps exact requested Datastream identity and does not trust rounded property IDs', async (context) => {
  context.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      '@iot.id': 9007199254740992,
      ObservedProperty: { '@iot.id': 9007199254740992 },
    })
  )
  const response = await call({
    action: 'datastream',
    datastreamId: '9007199254740993',
  })
  const result = await response.json()
  assert.equal(result.descriptor.id, '9007199254740993')
  assert.equal(result.descriptor.observedProperty.id, '')
})

test('automatic version capture preserves concurrency metadata when supported', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(url.searchParams.get('$select'), /systemTimeValidity/)
    assert.equal(url.searchParams.get('$expand'), 'Commit($select=id)')
    return Response.json({ value: [] })
  })
  const response = await call({ versions: 'auto' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('X-Local-QC-Version-Metadata'), 'available')
})
test('optional version metadata falls back for non-versioned read sources without changing primary values', async (context) => {
  let count = 0
  context.mock.method(globalThis, 'fetch', async (url) => {
    count++
    if (count === 1)
      return Response.json({ error: 'Unsupported property' }, { status: 400 })
    assert.equal(
      url.searchParams.get('$select'),
      '@iot.id,phenomenonTime,result,resultQuality'
    )
    assert.equal(url.searchParams.has('$expand'), false)
    return new Response(
      '{"value":[{"@iot.id":9007199254740993,"result":1.234567890123456789}]}'
    )
  })
  const response = await call({ versions: 'auto' })
  assert.equal(
    response.headers.get('X-Local-QC-Version-Metadata'),
    'unavailable'
  )
  assert.match(await response.text(), /9007199254740993/)
  assert.equal(count, 2)
})
