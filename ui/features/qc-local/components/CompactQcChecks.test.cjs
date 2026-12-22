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
const Tooltip = () => null
const { default: Checks } = compile(
  path.join(__dirname, 'CompactQcChecks.tsx'),
  {
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/features/qc/components/QcQualityDetails': {
      CheckDefinition: () => null,
    },
    '@heroui/tooltip': { Tooltip },
  }
)
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
}
const chips = (tree) => nodes(tree).filter((node) => node.type === 'button')
test('check chips retain stored slots and only change execution preference', () => {
  const constraints = [
    { type: 'flagRange', min: -20, max: 40 },
    { type: 'unsupported' },
    { type: 'flagNAN' },
  ]
  const original = JSON.stringify(constraints)
  const changes = []
  const buttons = chips(
    Checks({
      constraints,
      slots: [1, 3],
      disabled: false,
      onSlots: (value) => changes.push(value),
      children: 'run buttons',
    })
  )
  assert.deepEqual(
    buttons.map((node) => node.props['aria-pressed']),
    [true, false, true]
  )
  assert.deepEqual(
    buttons.map((node) => node.props.disabled),
    [false, true, false]
  )
  buttons[0].props.onClick()
  buttons[2].props.onClick()
  assert.deepEqual(changes, [[3], [1]])
  assert.equal(JSON.stringify(constraints), original)
})
test('off chip adds its slot in order and busy disables every chip', () => {
  const render = (disabled, onSlots = () => {}) =>
    chips(
      Checks({
        constraints: [
          { type: 'flagRange', min: 0, max: 10 },
          { type: 'flagNAN' },
        ],
        slots: [2],
        disabled,
        onSlots,
        children: null,
      })
    )
  let selected
  render(false, (value) => (selected = value))[0].props.onClick()
  assert.deepEqual(selected, [1, 2])
  assert(render(true).every((node) => node.props.disabled))
})
