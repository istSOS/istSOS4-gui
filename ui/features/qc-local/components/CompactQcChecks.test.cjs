/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
function compile(filename, mock = {}) {
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = module.paths
  loaded.require = (name) => {
    if (name in mock) return mock[name]
    if (name.startsWith('@/'))
      return compile(path.join(root, name.slice(2)) + '.ts')
    if (name.startsWith('.'))
      return compile(path.resolve(path.dirname(filename), name) + '.ts')
    return Module.prototype.require.call(loaded, name)
  }
  loaded._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
  return loaded.exports
}
const Button = () => null
const { default: Checks } = compile(
  path.join(__dirname, 'CompactQcChecks.tsx'),
  {
    'react-i18next': {
      useTranslation: () => ({
        t: (key, args) =>
          key === 'qc.local.qc_toolbar'
            ? `${args.selected} of ${args.available}`
            : key,
      }),
    },
    '@/features/qc/components/QcButton': { default: Button },
    '@/features/qc/components/QcExplanation': { default: () => null },
    '@/features/qc/components/QcQualityDetails': {
      CheckDefinition: () => null,
    },
  }
)
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
}
test('compact checks start collapsed, retain stored slots and only change execution preference', () => {
  const constraints = [
    { type: 'flagRange', min: -20, max: 40 },
    { type: 'unsupported' },
    { type: 'flagNAN' },
  ]
  const original = JSON.stringify(constraints)
  const changes = []
  const all = nodes(
    Checks({
      constraints,
      slots: [1, 3],
      disabled: false,
      onSlots: (value) => changes.push(value),
      children: 'run buttons',
    })
  )
  assert.equal(
    all.find((node) => node.type === 'details').props.open,
    undefined
  )
  assert.equal(
    all.find((node) => node.type === 'span').props.children,
    '2 of 2'
  )
  assert(
    all
      .find((node) => node.type === 'details')
      .props.children.flat(Infinity)
      .some((node) => node?.type === Button)
  )
  const inputs = all.filter((node) => node.type === 'input')
  assert.deepEqual(
    inputs.map((node) => node.props.checked),
    [true, false, true]
  )
  assert.deepEqual(
    inputs.map((node) => node.props.disabled),
    [false, true, false]
  )
  inputs[0].props.onChange({ target: { checked: false } })
  assert.deepEqual(changes, [[3]])
  assert.equal(JSON.stringify(constraints), original)
  assert.equal(all.find((node) => node.type === Button).props.isDisabled, true)
})
test('select all restores original runnable slot numbers and busy disables check controls', () => {
  const constraints = [
    { type: 'unsupported' },
    { type: 'flagRange', min: 0, max: 10 },
  ]
  let selected
  const render = (disabled) =>
    nodes(
      Checks({
        constraints,
        slots: [],
        disabled,
        onSlots: (value) => (selected = value),
        children: null,
      })
    )
  render(false)
    .find((node) => node.type === Button)
    .props.onPress()
  assert.deepEqual(selected, [2])
  assert(
    render(true)
      .filter((node) => node.type === 'input')
      .every((node) => node.props.disabled)
  )
  assert.equal(
    render(true).find((node) => node.type === Button).props.isDisabled,
    true
  )
})
