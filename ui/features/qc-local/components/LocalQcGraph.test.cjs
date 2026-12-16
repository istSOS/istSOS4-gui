/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')

test('progress-only parent renders leave chart options and zoom alone; data changes refresh presentation', () => {
  const effects = []
  let index = 0,
    options = 0,
    lastOption,
    zooms = 0
  const chart = {
    setOption(option) {
      lastOption = option
      options++
    },
    dispatchAction() {
      zooms++
    },
  }
  const t = (key) => key
  const filename = path.join(__dirname, 'LocalQcGraph.tsx')
  const component = new Module(filename, module)
  component.filename = filename
  component.paths = module.paths
  component.require = (name) => {
    if (name === 'react')
      return {
        useRef: () => ({ current: { querySelector: () => ({}) } }),
        useEffect(callback, deps) {
          const previous = effects[index]
          if (
            !previous ||
            !deps ||
            deps.some((dep, i) => !Object.is(dep, previous[i]))
          )
            callback()
          effects[index++] = deps
        },
      }
    if (name === 'react-i18next') return { useTranslation: () => ({ t }) }
    if (name === 'echarts') return { getInstanceByDom: () => chart }
    if (name === '@/features/qc/components/QcGraph')
      return { default: () => null }
    if (name === '@/features/qc/lib/bitmask')
      return { isMissing: (v) => v == null, numericValue: Number }
    if (name === '../lib/references')
      return { REFERENCE_COLORS: { ref1: '#8e44ad', ref2: '#b9770e' } }
    if (name === '../lib/tooltip')
      return { observationTooltip() {}, tooltipPosition() {} }
    return Module.prototype.require.call(component, name)
  }
  component._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
    filename
  )
  let props = {
    rows: [],
    drafts: {},
    previewTokens: {},
    utcOffset: 0,
    navigation: { range: [0, 100], version: 1 },
  }
  const render = (update) => {
    props = { ...props, ...update }
    index = 0
    component.exports.default(props)
  }
  render()
  assert.equal(options, 1)
  assert.equal(zooms, 1)
  for (let i = 0; i < 5; i++) render({ onSelect() {} })
  assert.equal(options, 1)
  assert.equal(zooms, 1)
  for (const update of [
    { rows: [] },
    { drafts: {} },
    { previewTokens: {} },
    { focusedKey: '1' },
    { utcOffset: 60 },
  ])
    render(update)
  assert.equal(options, 6)
  assert.equal(zooms, 1)
  render({
    references: [
      {
        slot: 'ref1',
        name: 'Reference',
        unit: 'C',
        points: [[1, 2, 0, 'timestamp', '2']],
      },
    ],
  })
  const reference = lastOption.series.find(
    (s) => s.id === 'local-reference-ref1'
  )
  assert.equal(reference.silent, true)
  assert.equal(reference.connectNulls, false)
  assert.deepEqual(reference.data, [[1, 2, 0, 'timestamp', '2']])
  assert.equal(zooms, 1)
  render({
    encoded: true,
    reviewBuckets: [
      [0, 1, { accepted: 100, rejected: 1 }],
      [1, 2, { accepted: 50, not_reviewed: 50 }],
      [2, 3, { accepted: 100 }],
    ],
  })
  const band = lastOption.series.find((s) => s.id === 'local-human-review')
  assert.equal(band.silent, true)
  assert.deepEqual(
    band.data.map((p) => p[3]),
    [2, 3, 1]
  )
  assert.equal(lastOption.yAxis[1].data[2], 'qc.human_review')
  assert.equal(zooms, 1)
  render({ navigation: { range: [20, 50], version: 2 } })
  assert.equal(zooms, 2)
})
