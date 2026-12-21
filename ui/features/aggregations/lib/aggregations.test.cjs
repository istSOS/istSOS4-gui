/* eslint-disable @typescript-eslint/no-require-imports -- Exercise TypeScript without adding a test framework. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')

const root = path.resolve(__dirname, '../../..')
const configuredSources = [
  {
    id: 'primary',
    name: 'Primary',
    apiRoot: 'https://primary.test/v1.1',
    authorizationEnabled: true,
    networkEnabled: true,
  },
  {
    id: 'secondary',
    name: 'Secondary',
    apiRoot: 'https://secondary.test/v1.1',
    authorizationEnabled: true,
  },
  {
    id: 'open',
    name: 'Open',
    apiRoot: 'https://open.test/v1.1',
    authorizationEnabled: false,
  },
]
const jwt = (role, exp = Math.floor(Date.now() / 1000) + 3600) =>
  `header.${Buffer.from(JSON.stringify({ role, exp })).toString('base64url')}.signature`
const primaryToken = jwt('administrator')
const cookieReads = []
const cache = new Map()
function load(relative) {
  const filename = path.resolve(root, relative)
  if (cache.has(filename)) return cache.get(filename).exports
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = module.paths
  cache.set(filename, loaded)
  loaded.require = (name) => {
    if (name === 'next/headers')
      return {
        cookies: async () => ({
          get: (key) => {
            cookieReads.push(key)
            return { value: primaryToken }
          },
        }),
      }
    if (name === '@/config/site')
      return { siteConfig: { authorizationEnabled: true } }
    if (name === '@/config/paths') return { normalizedBasePath: '/gui' }
    if (name === '@/server/data-sources/config')
      return {
        readDataSourcesConfigFile: async () => configuredSources,
        getPrimaryDataSource: (sources) => sources[0],
      }
    if (name.startsWith('@/')) return load(`${name.slice(2)}.ts`)
    if (name.startsWith('.'))
      return load(
        path.relative(root, path.resolve(path.dirname(filename), `${name}.ts`))
      )
    return Module.prototype.require.call(loaded, name)
  }
  loaded._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
  return loaded.exports
}

const { canManageAggregations } = load('features/aggregations/lib/access.ts')
const {
  AggregationFormError,
  buildAggregationPayload,
  initialAggregationForm,
} = load('features/aggregations/lib/form.ts')
const { aggregationRequest } = load('features/aggregations/lib/client.ts')
const { GET, POST, PATCH, DELETE } = load('app/api/aggregations/route.ts')
const streams = [
  { id: '1', name: 'rain', thing: 'Station', unit: 'mm' },
  { id: '2', name: 'temperature', thing: 'Station', unit: '°C' },
]
const form = (options = {}) => ({
  ...initialAggregationForm,
  datastreamId: '2',
  ...options,
})
const request = (
  method = 'GET',
  sourceId = 'primary',
  body = {},
  headers = {}
) =>
  new Request(`http://gui.test/api/aggregations?sourceId=${sourceId}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    ...(method === 'GET'
      ? {}
      : { body: JSON.stringify({ sourceId, ...body }) }),
  })
const formError = (options) => {
  try {
    buildAggregationPayload(form(options), streams)
  } catch (error) {
    assert.ok(error instanceof AggregationFormError)
    return [error.code, error.field]
  }
  assert.fail('expected a form error')
}
// Answers the list and the catalog the way istSOS4 does.
const upstream =
  (configurations = []) =>
  async (url) =>
    Response.json(
      new URL(url).pathname.endsWith('/Aggregations')
        ? { value: configurations }
        : { value: [] }
    )

test('only unexpired administrators can manage authenticated sources', () => {
  assert.equal(canManageAggregations(primaryToken, true), true)
  for (const token of [
    null,
    'invalid',
    jwt('viewer'),
    jwt('editor'),
    jwt('obs_manager'),
    jwt('administrator', 1),
    jwt('administrator', 0),
  ])
    assert.equal(canManageAggregations(token, true), false)
  assert.equal(canManageAggregations(null, false), true)
})

test('the default form sends the backend defaults for a sampled datastream', () => {
  assert.deepEqual(buildAggregationPayload(form(), streams), {
    datastreamId: 2,
    enabled: true,
    mode: 'sampled',
    referenceDatastreamId: null,
    ignoreQuality: false,
    minInputQuality: 2,
    forceQuality: null,
    minCoverage: null,
    maxConsecutiveMissing: null,
    boundaryMode: 'right_closed',
    label: 'right',
    utcOffsetMinutes: 60,
    startTime: null,
    endTime: null,
    missingValues: [-999.9],
  })
})

test('event series need a different reference and drop sampled-only rules', () => {
  const payload = buildAggregationPayload(
    form({
      datastreamId: '1',
      mode: 'event',
      referenceDatastreamId: '2',
      minCoverage: '0.8',
      maxConsecutiveMissing: '3',
    }),
    streams
  )
  assert.equal(payload.referenceDatastreamId, 2)
  assert.equal(payload.minCoverage, null)
  assert.equal(payload.maxConsecutiveMissing, null)
  assert.deepEqual(formError({ mode: 'event' }), [
    'required',
    'referenceDatastreamId',
  ])
  assert.deepEqual(formError({ mode: 'event', referenceDatastreamId: '2' }), [
    'differentStreams',
    'referenceDatastreamId',
  ])
})

test('sampled rules, period and sentinels are validated like the API', () => {
  const payload = buildAggregationPayload(
    form({
      minCoverage: '1',
      maxConsecutiveMissing: '0',
      startTime: '2025-01-01T00:00:00+01:00',
      endTime: '2026-01-01T00:00:00Z',
      missingValues: '-999.9, -9999, -999.9',
      utcOffsetMinutes: '-300',
    }),
    streams
  )
  assert.equal(payload.minCoverage, 1)
  assert.equal(payload.maxConsecutiveMissing, 0)
  assert.equal(payload.utcOffsetMinutes, -300)
  assert.deepEqual(payload.missingValues, [-999.9, -9999])
  assert.deepEqual(
    buildAggregationPayload(form({ missingValues: ' ' }), streams)
      .missingValues,
    []
  )
  for (const [options, expected] of [
    [{ datastreamId: '9' }, ['required', 'datastreamId']],
    [{ minInputQuality: '4' }, ['integer', 'minInputQuality']],
    [{ minInputQuality: '' }, ['integer', 'minInputQuality']],
    [{ minInputQuality: '1.5' }, ['integer', 'minInputQuality']],
    [{ minCoverage: '0' }, ['coverage', 'minCoverage']],
    [{ minCoverage: '1.2' }, ['coverage', 'minCoverage']],
    [{ maxConsecutiveMissing: '-1' }, ['integer', 'maxConsecutiveMissing']],
    [{ utcOffsetMinutes: '900' }, ['integer', 'utcOffsetMinutes']],
    [{ forceQuality: '-1' }, ['integer', 'forceQuality']],
    [{ startTime: '2025-01-01' }, ['datetime', 'startTime']],
    [
      {
        startTime: '2025-01-02T00:00:00Z',
        endTime: '2025-01-01T00:00:00Z',
      },
      ['period', 'endTime'],
    ],
    [{ missingValues: '1,,2' }, ['numberList', 'missingValues']],
  ])
    assert.deepEqual(formError(options), expected)
})

test('unknown sources and non-admin tokens cannot reach an upstream', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('must not fetch')
  })
  assert.equal((await GET(request('GET', 'https://attacker.test'))).status, 400)
  assert.equal((await GET(request('GET', 'secondary'))).status, 401)
  assert.equal(
    (
      await GET(
        request(
          'GET',
          'primary',
          {},
          { Authorization: `Bearer ${jwt('editor')}` }
        )
      )
    ).status,
    403
  )
  assert.equal(fetch.mock.callCount(), 0)
})

test('secondary source credentials never fall back to the primary cookie', async (context) => {
  cookieReads.length = 0
  const secondaryToken = jwt(
    'administrator',
    Math.floor(Date.now() / 1000) + 4000
  )
  const calls = []
  const answer = upstream()
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options })
    return answer(url)
  })
  assert.equal((await GET(request('GET', 'secondary'))).status, 401)
  assert.equal(
    (
      await GET(
        request(
          'GET',
          'secondary',
          {},
          { Authorization: `Bearer ${secondaryToken}` }
        )
      )
    ).status,
    200
  )
  assert.deepEqual(cookieReads, [])
  assert.equal(
    calls[0].url,
    'https://secondary.test/v1.1/Aggregations?$top=1000'
  )
  for (const call of calls) {
    assert.equal(call.options.headers.Authorization, `Bearer ${secondaryToken}`)
    assert.equal(call.options.redirect, 'error')
  }
})

test('authorization-disabled sources receive no primary credentials', async (context) => {
  const answer = upstream()
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.startsWith('https://open.test/v1.1/'))
    assert.equal(options.headers.Authorization, undefined)
    return answer(url)
  })
  assert.equal((await GET(request('GET', 'open'))).status, 200)
})

test('backend authentication is checked before the datastream catalog is read', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ message: 'revoked token' }, { status: 401 })
  )
  const response = await GET(request())
  assert.equal(response.status, 401)
  assert.equal(fetch.mock.callCount(), 1)
})

test('the list follows configuration and catalog pages from the configured origin', async (context) => {
  const calls = []
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url)
    assert.equal(options.headers.Authorization, `Bearer ${primaryToken}`)
    const parsed = new URL(url)
    const page = parsed.searchParams.has('$skip')
    if (parsed.pathname.endsWith('/Aggregations'))
      return Response.json(
        page
          ? { value: [{ id: 2, datastreamId: 2 }] }
          : {
              value: [{ id: 1, datastreamId: 1 }],
              '@iot.nextLink':
                'https://public.test/v1.1/Aggregations?$top=1000&$skip=1000',
            }
      )
    assert.equal(
      parsed.searchParams.get('$select'),
      'id,name,unitOfMeasurement'
    )
    assert.equal(parsed.searchParams.get('$expand'), 'Thing($select=name)')
    return Response.json(
      page
        ? {
            value: [
              { '@iot.id': 2, name: 'temperature', Thing: { name: 'Station' } },
            ],
          }
        : {
            value: [
              {
                '@iot.id': 1,
                name: 'rain',
                Thing: { name: 'Station' },
                unitOfMeasurement: { symbol: 'mm' },
              },
            ],
            '@iot.nextLink': 'https://public.test/v1.1/Datastreams?$skip=1',
          }
    )
  })
  const response = await GET(request())
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.deepEqual(
    data.configurations.map((item) => item.id),
    [1, 2]
  )
  assert.equal(data.datastreams.length, 2)
  assert.equal(
    calls.every((url) => url.startsWith('https://primary.test/v1.1/')),
    true
  )
})

test('a failed later page cannot appear as a complete catalog', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url) => {
    if (new URL(url).pathname.endsWith('/Aggregations'))
      return Response.json({ value: [] })
    return new URL(url).searchParams.has('$skip')
      ? Response.json({}, { status: 500 })
      : Response.json({
          value: [],
          '@iot.nextLink': '/v1.1/Datastreams?$skip=1',
        })
  })
  const response = await GET(request())
  assert.equal(response.status, 500)
  assert.equal(Object.hasOwn(await response.json(), 'datastreams'), false)
})

test('pagination rejects different collections and repeated pages', async (context) => {
  let next = '/v1.1/Users'
  context.mock.method(globalThis, 'fetch', async () =>
    Response.json({ value: [], '@iot.nextLink': next })
  )
  for (next of ['/v1.1/Users', '/v1.1/Aggregations?$top=1000']) {
    const response = await GET(request())
    assert.equal(response.status, 502)
  }
})

test('creation forwards the configuration unchanged', async (context) => {
  const configuration = buildAggregationPayload(
    form({ minCoverage: '0.8' }),
    streams
  )
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://primary.test/v1.1/Aggregations')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), configuration)
    return Response.json(
      { ...configuration, id: 42, initialized: false },
      { status: 201 }
    )
  })
  const response = await POST(request('POST', 'primary', { configuration }))
  assert.equal(response.status, 201)
  assert.equal((await response.json()).configuration.minCoverage, 0.8)
})

test('enable/disable only forwards the enabled flag to the selected configuration', async (context) => {
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://primary.test/v1.1/Aggregations(42)')
    assert.equal(options.method, 'PATCH')
    assert.deepEqual(JSON.parse(options.body), { enabled: false })
    return Response.json({ id: 42, enabled: false })
  })
  assert.equal(
    (
      await PATCH(
        request('PATCH', 'primary', { id: 42, enabled: false, mode: 'event' })
      )
    ).status,
    200
  )
})

test('deletion accepts the empty 204 and maps a missing configuration', async (context) => {
  let status = 204
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://primary.test/v1.1/Aggregations(42)')
    assert.equal(options.method, 'DELETE')
    assert.equal(options.body, undefined)
    return status === 204
      ? new Response(null, { status })
      : Response.json(
          { message: 'Aggregation configuration not found.' },
          { status }
        )
  })
  let response = await DELETE(request('DELETE', 'primary', { id: 42 }))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { deleted: true })
  status = 404
  response = await DELETE(request('DELETE', 'primary', { id: 42 }))
  assert.equal(response.status, 404)
  assert.equal((await response.json()).errorCode, 'notFound')
})

test('invalid IDs, non-boolean toggles and cross-origin writes do not reach upstreams', async (context) => {
  const fetch = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('must not fetch')
  })
  for (const body of [
    { id: '../Users', enabled: false },
    { id: 0, enabled: false },
    { id: 1, enabled: 'false' },
  ])
    assert.equal((await PATCH(request('PATCH', 'primary', body))).status, 400)
  assert.equal(
    (await DELETE(request('DELETE', 'primary', { id: '1)/x' }))).status,
    400
  )
  assert.equal(
    (await POST(request('POST', 'primary', { configuration: [] }))).status,
    400
  )
  assert.equal(
    (
      await POST(
        request(
          'POST',
          'primary',
          { configuration: {} },
          { origin: 'https://attacker.test' }
        )
      )
    ).status,
    403
  )
  assert.equal(
    (
      await POST(
        request(
          'POST',
          'primary',
          { configuration: {} },
          { 'Content-Type': 'text/plain' }
        )
      )
    ).status,
    400
  )
  assert.equal(fetch.mock.callCount(), 0)
})

test('same-origin writes behind Docker preserve the browser-facing host and port', async (context) => {
  context.mock.method(globalThis, 'fetch', async () => Response.json({ id: 1 }))
  const response = await POST(
    request(
      'POST',
      'primary',
      { configuration: {} },
      { origin: 'http://gui.test:2000', host: 'gui.test:2000' }
    )
  )
  assert.equal(response.status, 201)
})

test('duplicate, unsupported and validation errors remain actionable without upstream details', async (context) => {
  let status = 409
  context.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      { message: 'validation detail', stack: 'internal secret' },
      { status }
    )
  )
  for (const [code, errorCode] of [
    [409, 'duplicate'],
    [404, 'unsupported'],
    [503, 'unsupported'],
    [400, 'request'],
  ]) {
    status = code
    const response = await POST(
      request('POST', 'primary', { configuration: {} })
    )
    const data = await response.json()
    assert.equal(response.status, status)
    assert.equal(data.errorCode, errorCode)
    assert.equal(data.stack, undefined)
    assert.equal(data.error, status === 400 ? 'validation detail' : undefined)
  }
})

test('the client preserves base paths, source IDs and write failure uncertainty', async (context) => {
  let unavailable = false
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    if (unavailable) throw new TypeError('connection reset')
    assert.equal(url, '/gui/api/aggregations')
    assert.equal(options.headers.Authorization, 'Bearer secondary-token')
    const body = JSON.parse(options.body)
    assert.equal(body.sourceId, 'secondary')
    return Response.json(
      options.method === 'DELETE'
        ? { deleted: true }
        : { configuration: { id: 42, enabled: true } }
    )
  })
  await aggregationRequest('secondary', 'secondary-token', {
    method: 'PATCH',
    body: { id: 42, enabled: true },
  })
  await aggregationRequest('secondary', 'secondary-token', {
    method: 'DELETE',
    body: { id: 42 },
  })
  unavailable = true
  await assert.rejects(
    aggregationRequest('secondary', null, {
      method: 'POST',
      body: { configuration: {} },
    }),
    { code: 'mutationUnknown' }
  )
})

test('English and Italian provide the same aggregation translation keys', () => {
  const flatten = (value, prefix = '') =>
    Object.entries(value)
      .flatMap(([key, child]) =>
        typeof child === 'object'
          ? flatten(child, `${prefix}${key}.`)
          : [`${prefix}${key}`]
      )
      .sort()
  const en = JSON.parse(
    fs.readFileSync(path.join(root, 'locales/en/translation.json'))
  ).aggregations
  const it = JSON.parse(
    fs.readFileSync(path.join(root, 'locales/it/translation.json'))
  ).aggregations
  assert.deepEqual(flatten(en), flatten(it))
})
