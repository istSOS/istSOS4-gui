/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const { test } = require('node:test')
const ts = require('typescript')
function renderTable(overrides = {}) {
  const filename = `${__dirname}/ObservationTable.tsx`
  const component = new Module(filename, module)
  component.filename = filename
  component.paths = module.paths
  const Pagination = () => null
  const shown = [],
    changes = []
  component.require = (name) => {
    if (name === 'react')
      return {
        useEffect() {},
        useMemo: (fn) => fn(),
        useRef: (value) => ({ current: value }),
        useState: (value) => [value, () => {}],
      }
    if (name === 'react-i18next')
      return { useTranslation: () => ({ t: (key) => key }) }
    if (name === '@/components/table/TablePagination')
      return { default: Pagination }
    if (name === '@/components/table/TableColumnMenu')
      return { default: () => null }
    if (name === '@/components/table/tableStyles') return { tableStyles: {} }
    return Module.prototype.require.call(component, name)
  }
  component._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
  const rows = Array.from({ length: 25 }, (_, i) => ({
    key: String(i),
    time: '2025-01-01Z',
  }))
  const tree = component.exports.default({
    rows,
    columns: [],
    selected: [],
    onSelect() {},
    page: 8,
    onPage: (page) => changes.push(page),
    renderCells: (row) => {
      shown.push(row.key)
      return null
    },
    ...overrides,
  })
  const find = (node) =>
    !node
      ? undefined
      : node?.type === Pagination
        ? node
        : Array.isArray(node)
          ? node.map(find).find(Boolean)
          : find(node?.props?.children)
  return { shown, changes, pagination: find(tree), tree }
}
test('externally paginated observations render only supplied rows and retain the dataset page count', () => {
  const view = renderTable({ totalRows: 2500 })
  assert.equal(view.shown.length, 25)
  assert.equal(view.pagination.props.page, 9)
  assert.equal(view.pagination.props.pages, 100)
  view.pagination.props.onPage(10)
  assert.deepEqual(view.changes, [9])
})
test('ordinary client-side observation pagination retains its existing behavior', () => {
  const view = renderTable()
  assert.equal(view.shown.length, 25)
  assert.equal(view.pagination.props.page, 1)
  assert.equal(view.pagination.props.pages, 1)
})

const nodes = (node) =>
  Array.isArray(node)
    ? node.flatMap(nodes)
    : node?.props
      ? [node, ...nodes(node.props.children)]
      : []

test('correction checkboxes forward Shift-click and leave ordinary toggling to the caller', () => {
  const calls = []
  const { tree } = renderTable({
    onSelectCheckbox: (key, range) => calls.push([key, range]),
    onSelect: () => assert.fail('legacy checkbox handler'),
  })
  const checkbox = nodes(tree).find(
    (node) =>
      node.type === 'input' &&
      node.props['aria-label'].startsWith('qc.select_row ')
  )
  checkbox.props.onChange({ nativeEvent: { shiftKey: false } })
  checkbox.props.onChange({ nativeEvent: { shiftKey: true } })
  assert.deepEqual(calls, [
    ['0', false],
    ['0', true],
  ])
})

test('group headers span only their visible columns', () => {
  const { tree } = renderTable({
    columns: [
      { uid: 'time', name: 'Time' },
      { uid: 'original', name: 'Original', group: 'Values' },
      { uid: 'draft', name: 'Draft', group: 'Values' },
      { uid: 'quality', name: 'Quality', group: 'Quality' },
    ],
    defaultColumns: new Set(['time', 'draft']),
  })
  const headers = nodes(tree).filter((node) => node.type === 'th')
  const groups = headers.filter((node) => node.props.scope === 'colgroup')
  assert.deepEqual(
    groups.map(({ props }) => [props.children, props.colSpan]),
    [['Values', 1]]
  )
  assert.equal(
    headers.find(({ props }) => props['data-column'] === 'time').props.rowSpan,
    2
  )
  assert.equal(
    headers.find(({ props }) => props['data-column'] === 'draft').props.rowSpan,
    undefined
  )
})
