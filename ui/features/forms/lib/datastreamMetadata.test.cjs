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
  saqcDefaults,
} = app.load('features/forms/lib/datastreamMetadata.ts')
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
    { type: 'flagZScore', center: true },
    { type: 'flagZScore' },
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
  )
})

test('stored QC changes require acknowledgment and preserve exact array order', () => {
  const items = datastreamPropertyItems(properties),
    baseline = constraintsSignature(items)
  const reversed = datastreamPropertyItems({
    ...properties,
    constraints: [...properties.constraints].reverse(),
  })
  assert.equal(metadataIssue(reversed, baseline).code, 'review')
  assert.deepEqual(
    serializeDatastreamProperties(reversed, baseline, true).constraints,
    [...properties.constraints].reverse()
  )
  assert.equal(
    metadataIssue(
      datastreamPropertyItems({
        ...properties,
        constraints: [{ type: 'flagRange', min: 1, max: 100 }],
      }),
      baseline
    ).code,
    'review'
  )
  const removed = items.filter((item) => item.key !== 'constraints')
  assert.equal(metadataIssue(removed, baseline).code, 'review')
  assert.equal(
    serializeDatastreamProperties(removed, baseline, true).constraints,
    undefined
  )
  const first = datastreamPropertyItems({ constraints: [saqcDefaults.flagNAN] })
  assert.equal(metadataIssue(first, constraintsSignature([])).code, 'review')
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

function editorFixture(properties, editing = false) {
  const { load } = fixture({ ui: true })
  const Editor = load(
    'features/forms/components/wizard/DatastreamPropertiesEditor.tsx'
  ).default
  let data = {
    properties: datastreamPropertyItems(properties),
    ...(editing
      ? {
          originalConstraints: constraintsSignature(
            datastreamPropertyItems(properties)
          ),
          constraintsReviewed: false,
        }
      : {}),
  }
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
        data,
        onChange: (next) => {
          data = next
        },
      })
    )
    return results
  }
  return {
    nodes,
    get data() {
      return data
    },
  }
}

test('guided editor adds numeric SaQC definitions and preserves custom JSON during timing edits', () => {
  const editor = editorFixture({
    samplingFrequency: 'PT10M',
    custom: { nested: [1, true] },
  })
  const sampling = editor.nodes(
    (node) => node.type === 'input' && node.props.value === 'PT10M'
  )[0]
  sampling.props.onChange({ target: { value: 'PT5M' } })
  const add = editor.nodes(
    (node) =>
      node.type === 'button' &&
      node.props.children === 'datastreamMetadata.addCheck'
  )[0]
  add.props.onPress()
  const payload = serializeDatastreamProperties(editor.data.properties)
  assert.equal(payload.samplingFrequency, 'PT5M')
  assert.deepEqual(payload.custom, { nested: [1, true] })
  assert.deepEqual(payload.constraints, [
    { type: 'flagRange', min: 0, max: 100 },
  ])
})

test('guided reorder resets acknowledgment and requires deliberate review before saving the new slots', () => {
  const source = {
    constraints: [{ type: 'flagRange', min: 0, max: 10 }, { type: 'flagNAN' }],
  }
  const editor = editorFixture(source, true)
  editor
    .nodes(
      (node) => node.props?.['aria-label'] === 'datastreamMetadata.moveDown'
    )[0]
    .props.onPress()
  assert.equal(editor.data.constraintsReviewed, false)
  assert.equal(
    metadataIssue(
      editor.data.properties,
      editor.data.originalConstraints,
      editor.data.constraintsReviewed
    ).code,
    'review'
  )
  editor
    .nodes((node) => node.type === 'input' && node.props.type === 'checkbox')[0]
    .props.onChange({ target: { checked: true } })
  assert.deepEqual(
    serializeDatastreamProperties(
      editor.data.properties,
      editor.data.originalConstraints,
      editor.data.constraintsReviewed
    ).constraints,
    [...source.constraints].reverse()
  )
})

test('guided numeric overflow cannot silently become a null parameter', () => {
  const editor = editorFixture({
    constraints: [{ type: 'flagRange', min: 0, max: 100 }],
  })
  editor
    .nodes(
      (node) =>
        node.type === 'input' &&
        node.props.type === 'number' &&
        node.props.value === '100'
    )[0]
    .props.onChange({ target: { value: '1e999' } })
  assert.equal(metadataIssue(editor.data.properties).code, 'number')
})

test('function selection stores center=false for Z-score and labels streaming-incompatible checks', () => {
  const editor = editorFixture({
    constraints: [{ type: 'flagRange', min: 0, max: 100 }],
  })
  const functionSelect = editor.nodes(
    (node) => node.type === 'select' && node.props.value === 'flagRange'
  )[0]
  functionSelect.props.onChange({ target: { value: 'flagZScore' } })
  const payload = serializeDatastreamProperties(editor.data.properties)
  assert.equal(payload.constraints[0].center, false)
  assert.equal(payload.constraints[0].type, 'flagZScore')
  const jumpOptions = editor.nodes(
    (node) => node.type === 'option' && node.props.value === 'flagJumps'
  )
  assert.equal(
    jumpOptions.every((node) =>
      JSON.stringify(node.props.children).includes(
        'datastreamMetadata.manualOnly'
      )
    ),
    true
  )
  const { streamingChecks } = app.load(
    'features/forms/lib/datastreamMetadata.ts'
  )
  assert.deepEqual([...streamingChecks].sort(), [
    'flagConstants',
    'flagNAN',
    'flagRange',
    'flagZScore',
  ])
})

const { measurementIssue, datastreamChanges } = app.load(
  'features/forms/lib/datastreamFlow.ts'
)
const optionsForFlow = {
  thing: [{ value: '1', label: 'Station' }],
  sensor: [{ value: '2', label: 'Sensor' }],
  observedProperty: [{ value: '3', label: 'Temperature' }],
  network: [],
  datastream: [],
  location: [],
}
const validMeasurement = () => ({
  name: 'Temperature',
  description: 'Air temperature',
  observationType:
    'http://www.opengis.net/def/observationType/OGC-OM/2.0/OM_Measurement',
  thingId: '1',
  sensorId: '2',
  observedPropertyId: '3',
  networkId: '',
  unitOfMeasurement: [
    { key: 'name', value: 'Celsius' },
    { key: 'symbol', value: '°C' },
    { key: 'definition', value: '' },
  ],
  properties: datastreamPropertyItems(properties),
})

test('measurement validation rejects missing basics and associations outside the selected source', () => {
  const data = validMeasurement()
  assert.equal(measurementIssue(data, optionsForFlow, false), null)
  assert.equal(
    measurementIssue({ ...data, name: '' }, optionsForFlow, false),
    'name'
  )
  assert.equal(
    measurementIssue(
      { ...data, sensorId: 'foreign-source-id' },
      optionsForFlow,
      false
    ),
    'sensorId'
  )
  assert.equal(
    measurementIssue({ ...data, unitOfMeasurement: [] }, optionsForFlow, false),
    'unitOfMeasurement'
  )
  assert.equal(measurementIssue(data, optionsForFlow, true), 'networkId')
})

test('edit summary reports changed fields and preserves unit/property ordering semantics', () => {
  const before = validMeasurement()
  assert.deepEqual(
    datastreamChanges(before, {
      ...before,
      unitOfMeasurement: [...before.unitOfMeasurement].reverse(),
      properties: [...before.properties].reverse(),
    }),
    []
  )
  assert.deepEqual(
    datastreamChanges(before, {
      ...before,
      name: 'New name',
      properties: datastreamPropertyItems({
        ...properties,
        samplingFrequency: 'PT5M',
      }),
    }),
    ['name', 'samplingFrequency']
  )
  const reordered = {
    ...before,
    properties: datastreamPropertyItems({
      ...properties,
      constraints: [...properties.constraints].reverse(),
    }),
  }
  assert.deepEqual(datastreamChanges(before, reordered), ['constraints'])
})

function formFixture(context, initial = {}) {
  const states = [],
    memos = [],
    effects = []
  let stateIndex = 0,
    memoIndex = 0,
    effectIndex = 0,
    pending = [],
    dirty = false,
    current,
    closed = 0,
    refreshed = 0
  const equal = (a, b) =>
    a &&
    b &&
    a.length === b.length &&
    a.every((item, i) => Object.is(item, b[i]))
  const react = {
    useState(initial) {
      const index = stateIndex++
      if (!(index in states))
        states[index] = typeof initial === 'function' ? initial() : initial
      return [
        states[index],
        (value) => {
          const next =
            typeof value === 'function' ? value(states[index]) : value
          if (!Object.is(next, states[index])) {
            states[index] = next
            dirty = true
          }
        },
      ]
    },
    useMemo(callback, deps) {
      const index = memoIndex++
      if (!memos[index] || !equal(memos[index].deps, deps))
        memos[index] = { deps, value: callback() }
      return memos[index].value
    },
    useEffect(callback, deps) {
      const index = effectIndex++,
        previous = effects[index]
      if (!previous || !equal(previous.deps, deps))
        pending.push(() => {
          previous?.cleanup?.()
          effects[index] = { deps, cleanup: callback() }
        })
    },
  }
  const { load, writes } = fixture({
    ui: true,
    react,
    onRefresh: () => refreshed++,
  })
  const Form = load('features/forms/components/FormModal.tsx').default
  let props = {
    operation: 'create',
    isOpen: true,
    onClose: () => closed++,
    initialTab: 'datastream',
    initialSingleDraft: { datastream: validMeasurement() },
    writableDataSources: [
      { id: 'primary', name: 'Primary', endpoint: 'https://primary.test/v1.1' },
    ],
    existingEntities: {
      things: [{ '@iot.id': 1, name: 'Station' }],
      sensors: [{ '@iot.id': 2, name: 'Sensor' }],
      observedProperties: [{ '@iot.id': 3, name: 'Temperature' }],
      locations: [],
      networks: [],
      datastreams: [],
    },
    ...initial,
  }
  const render = (update = {}) => {
    props = { ...props, ...update }
    let loops = 0
    do {
      if (++loops > 30) throw Error('Form render loop')
      dirty = false
      stateIndex = memoIndex = effectIndex = 0
      pending = []
      current = Form(props)
      pending.forEach((callback) => callback())
    } while (dirty)
  }
  const nodes = (predicate) => {
    const result = []
    const visit = (node) => {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node || typeof node !== 'object') return
      if (node.type === 'Modal' && !node.props.isOpen) return
      if (predicate(node)) result.push(node)
      visit(node.props?.children)
    }
    visit(current)
    return result
  }
  render()
  context.after(() => effects.forEach((effect) => effect.cleanup?.()))
  return {
    Form,
    nodes,
    render,
    writes,
    get closed() {
      return closed
    },
    get refreshed() {
      return refreshed
    },
    async submit() {
      await nodes((node) => node.type === 'form')[0].props.onSubmit({
        preventDefault() {},
      })
      render()
    },
    fields() {
      return nodes((node) => node.type?.name === 'EntityFields')[0]
    },
  }
}

test('new Datastream uses measurement, configuration and review before its only write', async (context) => {
  const form = formFixture(context)
  assert.equal(form.fields().props.datastreamPanel, 'measurement')
  assert.equal(form.writes.length, 0)
  await form.submit()
  assert.equal(form.fields().props.datastreamPanel, 'configuration')
  await form.submit()
  assert.equal(form.fields(), undefined)
  assert.equal(
    form.nodes((node) => node.type?.name === 'DatastreamSummary').length,
    1
  )
  assert.equal(form.writes.length, 0)
  await form.submit()
  assert.deepEqual(
    form.writes.map((write) => write.operation),
    ['createDatastream']
  )
  assert.deepEqual(form.writes[0].args[0].properties, properties)
  assert.equal(form.closed, 1)
  assert.equal(form.refreshed, 1)
})

test('focused Datastream edit switches its own panels and never edits linked entities', async (context) => {
  const form = formFixture(context, {
    operation: 'edit',
    editTargets: { datastream: '42', thing: '1', sensor: '2' },
  })
  assert.equal(form.nodes((node) => node.type?.name === 'StepCard').length, 0)
  form
    .nodes((node) => node.type === 'Tabs')[0]
    .props.onSelectionChange('quality')
  form.render()
  assert.equal(form.fields().props.datastreamPanel, 'quality')
  await form.submit()
  assert.deepEqual(
    form.writes.map((write) => write.operation),
    ['updateDatastream']
  )
  assert.equal(form.writes[0].args[0], '42')
})

test('inline related creation keeps the parent draft and selects the returned source-scoped identity', (context) => {
  const form = formFixture(context)
  form.fields().props.onCreateRelated('sensor')
  form.render()
  const child = form.nodes((node) => node.type === form.Form)[0]
  assert.equal(child.props.lockedSingleEntity, 'sensor')
  assert.equal(
    child.props.initialSingleDataSourceEndpoint,
    'https://primary.test/v1.1'
  )
  child.props.onEntityCreated('sensor', '99', 'New sensor')
  form.render()
  assert.equal(form.fields().props.data.sensorId, '99')
  assert.equal(form.fields().props.data.name, 'Temperature')
  assert.deepEqual(
    form.fields().props.data.properties,
    datastreamPropertyItems(properties)
  )
  assert.equal(
    form
      .fields()
      .props.existingOptions.sensor.some(
        (option) => option.value === '99' && option.label === 'New sensor'
      ),
    true
  )
  assert.equal(form.nodes((node) => node.type === form.Form).length, 0)
  assert.equal(form.writes.length, 0)
})

test('invalid measurement or configuration cannot advance to review or create entities', async (context) => {
  const form = formFixture(context, {
    initialSingleDraft: { datastream: { ...validMeasurement(), sensorId: '' } },
  })
  await form.submit()
  assert.equal(form.fields().props.datastreamPanel, 'measurement')
  form.fields().props.onChange({
    ...validMeasurement(),
    properties: [{ key: 'samplingFrequency', value: 'P1M' }],
  })
  form.render()
  await form.submit()
  await form.submit()
  assert.equal(form.fields().props.datastreamPanel, 'configuration')
  assert.equal(form.writes.length, 0)
})

test('separate related-entity save returns a confirmed ID without refreshing the unfinished parent form', async (context) => {
  const created = []
  const child = formFixture(context, {
    initialTab: 'sensor',
    lockedSingleEntity: 'sensor',
    initialSingleDraft: {
      sensor: {
        name: 'Sensor',
        description: 'Processing sensor',
        encodingType: 'application/pdf',
        metadata: 'https://sensor.test/manual.pdf',
        properties: [],
      },
    },
    onEntityCreated: (...args) => created.push(args),
  })
  await child.submit()
  assert.deepEqual(
    child.writes.map((write) => write.operation),
    ['createSensor']
  )
  assert.deepEqual(created, [['sensor', '9', 'Sensor']])
  assert.equal(child.refreshed, 0)
  assert.equal(child.closed, 1)
})

test('metadata help stays behind info icons and focused panels retain their drafts', () => {
  const { load } = fixture({ ui: true })
  const Editor = load(
    'features/forms/components/wizard/DatastreamPropertiesEditor.tsx'
  ).default
  const data = {
    ...validMeasurement(),
    originalConstraints: constraintsSignature(
      datastreamPropertyItems(properties)
    ),
  }
  for (const section of ['processing', 'quality', 'custom']) {
    const tree = Editor({ data, onChange() {}, section })
    let icons = 0
    const paragraphs = []
    const visit = (node, inInfo = false) => {
      if (Array.isArray(node))
        return node.forEach((child) => visit(child, inInfo))
      if (!node || typeof node !== 'object') return
      const info = inInfo || node.type?.name === 'InfoHint'
      if (node.type?.name === 'InfoHint') icons++
      if (node.type === 'p' && !info)
        paragraphs.push(String(node.props.children))
      visit(node.props?.children, info)
    }
    visit(tree)
    assert.ok(icons > 0)
    assert.equal(
      paragraphs.some(
        (text) =>
          text.includes('Hint') ||
          text.includes('.hints.') ||
          text.includes('.review')
      ),
      false
    )
  }
  const Info = load('features/forms/components/wizard/InfoHint.tsx').default
  const explanation = Info({ title: 'Sampling', children: 'Details' })
  assert.equal(explanation.props.icon, true)
})
