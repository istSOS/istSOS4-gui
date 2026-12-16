/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../../..')
function compile(filename, mocks = {}) {
  const m = new Module(filename, module)
  m.filename = filename
  m.paths = module.paths
  m.require = (name) =>
    name in mocks
      ? mocks[name]
      : name.startsWith('@/')
        ? compile(path.join(root, name.slice(2)) + '.ts', mocks)
        : Module.prototype.require.call(m, name)
  m._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
  return m.exports
}
const route = compile(path.join(__dirname, 'route.ts'), {
  'next/server': { NextResponse: Response },
  'next/headers': {
    cookies: async () => ({ get: () => ({ value: 'fixture-cookie' }) }),
  },
  '@/server/data-sources/config': {
    readDataSourcesConfigFile: async () => [
      {
        id: 's',
        name: 'Source',
        apiRoot: 'https://source.test/v1.1/',
        networkEnabled: true,
      },
    ],
    getPrimaryDataSource: (sources) => sources[0],
  },
})
async function read(context, profile) {
  const requests = []
  context.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    requests.push(url)
    assert.equal(options.headers.Authorization, 'Bearer fixture-cookie')
    if (url.pathname === '/v1.1/Things')
      return Response.json({
        value: [
          {
            '@iot.id': 1,
            name: 'Station',
            Datastreams: [
              {
                '@iot.id': 10,
                name: 'First',
                phenomenonTime: '2025-01-01/2026-01-01',
                properties: {
                  constraints: [{ type: 'flagRange', min: 0, max: 10 }],
                },
              },
            ],
            'Datastreams@iot.nextLink':
              'https://public.test/v1.1/Things(1)/Datastreams?$skip=1',
            'Locations@iot.nextLink':
              'https://public.test/v1.1/Things(1)/Locations?$skip=1',
          },
        ],
      })
    if (url.pathname.endsWith('/Datastreams'))
      return Response.json({ value: [{ '@iot.id': 11, name: 'Second' }] })
    if (url.pathname.endsWith('/Locations'))
      return Response.json({ value: [{ '@iot.id': 2 }] })
    if (
      ['/v1.1/Sensors', '/v1.1/ObservedProperties', '/v1.1/Networks'].includes(
        url.pathname
      )
    )
      return Response.json({ value: [{ id: 1, name: 'Catalogue' }] })
    throw Error('Unexpected discovery request ' + url)
  })
  const response = await route.POST(
    new Request('http://gui.test/api/data-sources/things', {
      method: 'POST',
      body: JSON.stringify({ profile, tokens: {} }),
    })
  )
  assert.equal(response.status, 200)
  return { data: await response.json(), requests }
}
test('Local discovery skips unused catalogues, latest observations and locations while retaining all Datastream pages and metadata', async (context) => {
  const { data, requests } = await read(context, 'qc-local')
  assert.equal(requests.length, 2)
  assert.equal(requests[0].searchParams.get('$expand'), 'Datastreams')
  assert.equal(requests[1].origin, 'https://source.test')
  assert.equal(requests[1].searchParams.get('$skip'), '1')
  assert.equal(requests[1].searchParams.has('$expand'), false)
  assert.deepEqual(
    data.things[0].Datastreams.map((ds) => ds['@iot.id']),
    [10, 11]
  )
  assert.equal(
    data.things[0].Datastreams[0].phenomenonTime,
    '2025-01-01/2026-01-01'
  )
  assert.equal(
    data.things[0].Datastreams[0].properties.constraints[0].type,
    'flagRange'
  )
  assert.equal(data.things[0].Datastreams[1].__sourceId, 's')
  assert.deepEqual(data.sensors, [])
  assert.deepEqual(data.observedProperties, [])
  assert.deepEqual(data.networks, [])
  assert.equal(data.sources[0].error, null)
})
test('default discovery preserves existing catalogues, latest observation expansion and complete locations', async (context) => {
  const { data, requests } = await read(context)
  assert.equal(requests.length, 6)
  assert.match(requests[0].searchParams.get('$expand'), /Observations\(\$top=1/)
  assert.match(requests[0].searchParams.get('$expand'), /,Locations$/)
  assert.equal(data.sensors.length, 1)
  assert.equal(data.observedProperties.length, 1)
  assert.equal(data.networks.length, 1)
  assert.equal(data.things[0].Locations.length, 1)
  assert.match(
    requests
      .find((url) => url.pathname.endsWith('/Datastreams'))
      .searchParams.get('$expand'),
    /ObservedProperty/
  )
})
