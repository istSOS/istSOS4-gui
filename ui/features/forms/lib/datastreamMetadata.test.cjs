/* eslint-disable @typescript-eslint/no-require-imports -- Exercise real form serializers and submit flows with mocked writes. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
function fixture(options = {}) {
  const cache = new Map(),
    writes = []
  const siteConfig = {
    api_root: 'https://primary.test/v1.1',
    networkEnabled: false,
    versioning: false,
  }
  function load(relative) {
    const filename = path.resolve(root, relative)
    if (cache.has(filename)) return cache.get(filename).exports
    const loaded = new Module(filename, module)
    loaded.filename = filename
    loaded.paths = module.paths
    cache.set(filename, loaded)
    loaded.require = (name) => {
      if (options.ui && name === 'react')
        return options.react ?? { useState: (initial) => [initial, () => {}] }
      if (options.ui && name.startsWith('@heroui/'))
        return new Proxy(
          {},
          {
            get: (_target, key) =>
              key === 'Button'
                ? 'button'
                : key === 'Form'
                  ? 'form'
                  : String(key),
          }
        )
      if (options.ui && name === 'next/navigation')
        return { useRouter: () => ({ refresh: () => options.onRefresh?.() }) }
      if (options.ui && name === '@/context/AuthContext')
        return { useAuth: () => ({ token: 'test-token' }) }
      if (options.ui && name === '@/lib/dataSourceTokens')
        return { getDataSourceToken: () => null, setDataSourceToken: () => {} }
      if (options.ui && name === '@/features/map/components/LeafletMiniMap')
        return { __esModule: true, default: 'map' }
      if (options.ui && name === 'react-i18next')
        return { useTranslation: () => ({ t: (key) => key }) }
      if (name === '@/config/site') return { siteConfig }
      if (name === '@/config/paths') return { normalizedBasePath: '' }
      if (name.startsWith('@/services/'))
        return new Proxy(
          {},
          {
            get:
              (_target, operation) =>
              async (...args) => {
                writes.push({ operation, args })
                return { '@iot.id': 9 }
              },
          }
        )
      if (name.startsWith('@/')) {
        const file = name.slice(2)
        return load(
          `${file}${fs.existsSync(path.join(root, `${file}.ts`)) ? '.ts' : '.tsx'}`
        )
      }
      if (name.startsWith('.'))
        return load(
          path.relative(
            root,
            path.resolve(
              path.dirname(filename),
              `${name}${fs.existsSync(path.resolve(path.dirname(filename), `${name}.ts`)) ? '.ts' : '.tsx'}`
            )
          )
        )
      return Module.prototype.require.call(loaded, name)
    }
    loaded._compile(
      ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      }).outputText,
      filename
    )
    return loaded.exports
  }
  return { load, writes }
}
const app = fixture()
const {
  datastreamPropertyItems,
  propertyValue,
  serializeDatastreamProperties,
  constraintsSignature,
  metadataIssue,
  constraintProblem,
  fixedDuration,
} = app.load('features/forms/lib/datastreamMetadata.ts')
const { TEST_DEFAULTS: saqcDefaults } = app.load('features/qc/lib/schema.ts')
const properties = {
  samplingFrequency: 'PT10M',
  acquisitionFrequency: 'PT1H',
  calculationMethod: 'Instantaneous measurement',
  constraints: [
    { type: 'flagRange', min: 0, max: 100 },
    { type: 'flagZScore', window: '3h', center: false, thresh: 3 },
  ],
  custom: { nested: ['a', 42, null, false] },
  number: 0,
  enabled: false,
  nothing: null,
  numericText: '0012',
  jsonText: '{"key":1}',
  emptyText: '',
}

test('datastream edit round-trips nested properties, constraints and JSON types without string coercion', () => {
  const items = datastreamPropertyItems(properties)
  assert.deepEqual(
    serializeDatastreamProperties(items, constraintsSignature(items)),
    properties
  )
  assert.equal(
    propertyValue(items.find((item) => item.key === 'numericText')),
    '0012'
  )
  assert.equal(
    propertyValue(items.find((item) => item.key === 'jsonText')),
    '{"key":1}'
  )
  const { buildDatastreamEditFormState } = app.load(
    'features/home/lib/buildDatastreamEditFormState.ts'
  )
  const edit = buildDatastreamEditFormState({
    datastream: { '@iot.id': 1, name: 'Temperature', properties },
    selectedThing: null,
  })
  assert.deepEqual(
    serializeDatastreamProperties(
      edit.initialSingleDraft.datastream.properties,
      edit.initialSingleDraft.datastream.originalConstraints
    ),
    properties
  )
})

test('new metadata creates real constraint arrays and explicit JSON custom values', () => {
  const items = [
    { key: 'samplingFrequency', value: 'PT5M' },
    { key: 'constraints', value: '[{"type":"flagRange","min":0,"max":10}]' },
    { key: 'threshold', value: '2', valueType: 'json' },
    { key: 'status', value: 'false', valueType: 'text' },
  ]
  const result = serializeDatastreamProperties(items)
  assert.equal(Array.isArray(result.constraints), true)
  assert.equal(result.threshold, 2)
  assert.equal(result.status, 'false')
  assert.deepEqual(serializeDatastreamProperties([]), {})
})

test('duplicates, invalid JSON and non-finite JSON numbers cannot silently replace metadata', () => {
  for (const items of [
    [
      { key: 'a', value: 'first' },
      { key: ' a ', value: 'second' },
    ],
    [{ key: '', value: 'without key' }],
    [{ key: 'custom', value: '{bad}', valueType: 'json' }],
    [{ key: 'custom', value: '{"value":1e999}', valueType: 'json' }],
    [{ key: 'constraints', value: '{}' }],
  ])
    assert.notEqual(metadataIssue(items), null)
})

test('fixed sampling/acquisition durations reject zero and calendar durations', () => {
  for (const value of ['PT10M', 'PT1H', 'P1D', 'P1W', 'P1DT2H30M', 'PT0.5S'])
    assert.equal(fixedDuration(value), true, value)
  for (const value of [
    'P',
    'PT',
    'P1DT',
    'PT0S',
    'P1M',
    'P1Y',
    '-PT10M',
    '10min',
    'PT1e999S',
  ])
    assert.equal(fixedDuration(value), false, value)
  assert.equal(
    metadataIssue([{ key: 'samplingFrequency', value: 'P1M' }]).code,
    'duration'
  )
  assert.deepEqual(
    serializeDatastreamProperties([{ key: 'samplingFrequency', value: '' }]),
    {}
  )
})

test('all six guided examples conform to current QC parameter rules', () => {
  assert.equal(Object.keys(saqcDefaults).length, 6)
  for (const constraint of Object.values(saqcDefaults))
    assert.equal(constraintProblem(constraint), null, constraint.type)
  const invalid = [
    { type: 'flagRange', min: 10, max: 1 },
    { type: 'flagRange', min: '0' },
    { type: 'flagRange', mn: 0 },
    { type: 'flagRange', column: 'other' },
    { type: 'flagRange', column: '' },
    { type: 'flagRange', column: null },
    { type: 'flagRange', flag: 255 },
    { type: 'flagConstants', window: '3m' },
    { type: 'flagConstants', window: '1.5h' },
    { type: 'flagConstants' },
    { type: 'flagConstants', window: '3h' },
    { type: 'flagJumps', window: '0min' },
    { type: 'flagJumps', window: '3min', thresh: -1 },
    { type: 'flagZScore', center: false, method: 'other' },
    { type: 'flagByVariance', window: '1h', maxna: -1 },
    { type: 'flagConstants', window: '1h', min_periods: 0 },
  ]
  for (const constraint of invalid)
    assert.notEqual(
      constraintProblem(constraint),
      null,
      JSON.stringify(constraint)
    )
  assert.equal(
    constraintProblem({ type: 'flagJumps', window: '3min', min_periods: 0 }),
    null
  ) // The streaming QC accepts either center and no window (backend defaults).
  assert.equal(constraintProblem({ type: 'flagZScore', center: true }), null)
  assert.equal(constraintProblem({ type: 'flagZScore' }), null)
})

test('an edit keeps stored QC order and lets checks be removed', () => {
  const items = datastreamPropertyItems(properties),
    baseline = constraintsSignature(items)
  const reversed = datastreamPropertyItems({
    ...properties,
    constraints: [...properties.constraints].reverse(),
  })
  assert.equal(metadataIssue(reversed, baseline), null)
  assert.deepEqual(
    serializeDatastreamProperties(reversed, baseline).constraints,
    [...properties.constraints].reverse()
  )
  const removed = items.filter((item) => item.key !== 'constraints')
  assert.equal(
    serializeDatastreamProperties(removed, baseline).constraints,
    undefined
  )
  // A stored check the form cannot create still passes while untouched.
  const legacy = datastreamPropertyItems({
    constraints: [{ type: 'customFunction' }],
  })
  assert.equal(metadataIssue(legacy, constraintsSignature(legacy)), null)
  assert.equal(metadataIssue(legacy).code, 'unsupported')
})

test('unsupported and long existing constraint definitions survive unrelated edits', () => {
  for (const constraints of [
    null,
    'legacy definition',
    [{ type: 'customFunction', custom: { values: [1, 2] } }],
    Array.from({ length: 6 }, () => ({ type: 'flagNAN' })),
  ]) {
    const items = datastreamPropertyItems({
      constraints,
      custom: { keep: true },
    })
    const baseline = constraintsSignature(items)
    assert.deepEqual(
      serializeDatastreamProperties(
        [...items, { key: 'new', value: 'text' }],
        baseline
      ).constraints,
      constraints
    )
  }
  assert.equal(
    metadataIssue(
      datastreamPropertyItems({
        constraints: Array.from({ length: 5 }, () => saqcDefaults.flagNAN),
      })
    ).code,
    'limit'
  )
  assert.equal(
    metadataIssue(
      datastreamPropertyItems({ constraints: [{ type: 'customFunction' }] })
    ).code,
    'unsupported'
  )
})

test('single edit sends typed complete properties to the selected source and never writes observations', async () => {
  const { load, writes } = fixture()
  const { createInitialSingleDraft } = load(
    'features/forms/components/wizard/types.ts'
  )
  const { executeSingleSubmitFlow } = load(
    'features/forms/components/wizard/singleSubmit.ts'
  )
  const draft = createInitialSingleDraft()
  const items = datastreamPropertyItems(properties)
  draft.datastream = {
    ...draft.datastream,
    name: 'Temperature',
    properties: items,
    originalConstraints: constraintsSignature(items),
  }
  const result = await executeSingleSubmitFlow({
    operation: 'edit',
    singleEntity: 'datastream',
    singleDraft: draft,
    editTargets: { datastream: '42' },
    entityLabel: 'Datastream',
    requiresCommitMessage: true,
    commitMessage: 'Describe processing',
    requestToken: 'source-token',
    selectedEndpoint: 'https://secondary.test/v1.1',
  })
  assert.deepEqual(result, { ok: true })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].operation, 'updateDatastream')
  assert.equal(writes[0].args[0], '42')
  assert.deepEqual(writes[0].args[1].properties, properties)
  assert.equal(writes[0].args[1].originalConstraints, undefined)
  assert.equal(writes[0].args[1].constraintsReviewed, undefined)
  assert.equal(writes[0].args[2], 'source-token')
  assert.equal(writes[0].args[3], 'https://secondary.test/v1.1')
})

test('associated creation validates datastream metadata before creating any linked entity', async () => {
  const { load, writes } = fixture()
  const { createInitialAssociatedDraft } = load(
    'features/forms/components/wizard/types.ts'
  )
  const { executeAssociatedSubmitFlow } = load(
    'features/forms/components/wizard/associatedSubmit.ts'
  )
  const draft = createInitialAssociatedDraft()
  draft.thing.source = 'new'
  draft.thing.formData.name = 'Station'
  draft.datastream.source = 'new'
  draft.datastream.formData.properties = [
    { key: 'samplingFrequency', value: 'P1M' },
  ]
  await assert.rejects(
    executeAssociatedSubmitFlow({
      associatedDraft: draft,
      commitMessage: '',
      selectedEndpoint: 'https://secondary.test/v1.1',
    }),
    { issue: { code: 'duration', key: 'samplingFrequency' } }
  )
  assert.deepEqual(writes, [])
  draft.datastream.formData.properties = datastreamPropertyItems(properties)
  await executeAssociatedSubmitFlow({
    associatedDraft: draft,
    commitMessage: 'Create station',
    selectedEndpoint: 'https://secondary.test/v1.1',
  })
  assert.deepEqual(
    writes.map((write) => write.operation),
    ['createThing', 'createDatastream']
  )
  assert.deepEqual(writes[1].args[0].properties, properties)
})

test('English and Italian expose identical guided metadata translations', () => {
  const flatten = (value, prefix = '') =>
    Object.entries(value)
      .flatMap(([key, child]) =>
        typeof child === 'object'
          ? flatten(child, `${prefix}${key}.`)
          : `${prefix}${key}`
      )
      .sort()
  const read = (language) =>
    JSON.parse(
      fs.readFileSync(
        path.join(root, `locales/${language}/translation.json`),
        'utf8'
      )
    ).datastreamMetadata
  assert.deepEqual(flatten(read('en')), flatten(read('it')))
})

function editorFixture(properties) {
  const { load } = fixture({ ui: true })
  const Editor = load(
    'features/forms/components/wizard/DatastreamPropertiesEditor.tsx'
  ).default
  let items = datastreamPropertyItems(properties)
  const nodes = (predicate) => {
    const results = []
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node || typeof node !== 'object') return
      if (predicate(node)) results.push(node)
      visit(node.props?.children)
    }
    visit(
      Editor({
        items,
        onChange: (next) => {
          items = next
        },
      })
    )
    return results
  }
  return {
    nodes,
    get items() {
      return items
    },
  }
}

test('guided editor adds a check with its defaults and preserves custom JSON during timing edits', () => {
  const editor = editorFixture({
    samplingFrequency: 'PT10M',
    custom: { nested: [1, true] },
  })
  editor
    .nodes((node) => node.type === 'Input' && node.props.value === 'PT10M')[0]
    .props.onChange({ target: { value: 'PT5M' } })
  editor
    .nodes((node) => node.props?.label === 'datastreamMetadata.addCheck')[0]
    .props.onClick()
  const payload = serializeDatastreamProperties(editor.items)
  assert.equal(payload.samplingFrequency, 'PT5M')
  assert.deepEqual(payload.custom, { nested: [1, true] })
  assert.deepEqual(payload.constraints, [{ type: 'flagRange' }])
})

test('guided numeric overflow cannot silently become a null parameter', () => {
  const editor = editorFixture({
    constraints: [{ type: 'flagRange', min: 0, max: 100 }],
  })
  editor
    .nodes(
      (node) =>
        node.type === 'Input' &&
        node.props.type === 'number' &&
        node.props.value === '100'
    )[0]
    .props.onChange({ target: { value: '1e999' } })
  assert.equal(metadataIssue(editor.items).code, 'number')
})

test('function selection uses the streaming defaults, Z-score centered', () => {
  const editor = editorFixture({
    constraints: [{ type: 'flagRange', min: 0, max: 100 }],
  })
  editor
    .nodes(
      (node) =>
        node.type === 'Select' && node.props.selectedKeys?.[0] === 'flagRange'
    )[0]
    .props.onChange({ target: { value: 'flagZScore' } })
  assert.deepEqual(serializeDatastreamProperties(editor.items).constraints, [
    { type: 'flagZScore', method: 'standard', thresh: 3, center: true },
  ])
  const constants = editorFixture({ constraints: [{ type: 'flagRange' }] })
  constants
    .nodes(
      (node) =>
        node.type === 'Select' && node.props.selectedKeys?.[0] === 'flagRange'
    )[0]
    .props.onChange({ target: { value: 'flagConstants' } })
  // Window has no default: the check is incomplete until it is set.
  assert.equal(metadataIssue(constants.items).code, 'window')
})

test('every entity keeps nested properties and unit of measurement typed', () => {
  const { toKeyValueItems } = app.load('features/home/lib/utils.ts')
  const { normalizeEntityPayload } = app.load(
    'features/forms/components/wizard/utils.ts'
  )
  const properties = { nested: { a: [1, true] }, count: 2, label: 'x' }
  const thing = normalizeEntityPayload('thing', {
    name: 'T',
    description: '',
    locationId: '',
    properties: toKeyValueItems(properties),
  })
  assert.deepEqual(thing.properties, properties)
  const unit = { name: 'Percent', symbol: '%', extra: { scale: 1 } }
  const datastream = normalizeEntityPayload('datastream', {
    name: 'D',
    description: '',
    observationType: '',
    thingId: '',
    sensorId: '',
    observedPropertyId: '',
    networkId: '',
    unitOfMeasurement: toKeyValueItems(unit),
    properties: [],
  })
  assert.deepEqual(datastream.unitOfMeasurement, unit)
})

test('location payloads distinguish omitted coordinates from explicit zero', () => {
  const { normalizeEntityPayload } = app.load(
    'features/forms/components/wizard/utils.ts'
  )
  const point = (location) =>
    normalizeEntityPayload('location', {
      location,
      encodingType: '',
      properties: [],
    }).location

  for (const input of ['12,', ', 45', ',', '  ,  ', '12,   ', '12']) {
    assert.equal(point(input), null, input)
  }
  assert.deepEqual(point('0, 0'), { type: 'Point', coordinates: [0, 0] })
  assert.deepEqual(point(' -12.5, 0 '), {
    type: 'Point',
    coordinates: [-12.5, 0],
  })
  for (const coordinates of [[12], [null, 45], [12, '']]) {
    assert.equal(point(JSON.stringify({ type: 'Point', coordinates })), null)
  }
  const geojson = { type: 'Point', coordinates: [0, 45, 100] }
  assert.deepEqual(point(JSON.stringify(geojson)), geojson)
})

test('location edit reprojects a stored CRS to WGS84 lon/lat with full precision', () => {
  const { toLocationValue } = app.load('features/home/lib/utils.ts')
  // Lumino (TI) in Swiss LV95: lands in Ticino, not off the map.
  const [lon, lat] = toLocationValue({
    type: 'Point',
    coordinates: [2724678, 1122643],
    crs: { type: 'name', properties: { name: 'EPSG:2056' } },
  })
    .split(',')
    .map(Number)
  assert.ok(lon > 9 && lon < 9.2 && lat > 46.1 && lat < 46.3, `${lon}, ${lat}`)
  assert.equal(
    toLocationValue({ type: 'Point', coordinates: [9.0612346, 46.2312344] }),
    '9.061235, 46.231234'
  )
})
