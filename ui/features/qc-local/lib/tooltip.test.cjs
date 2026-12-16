/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
process.env.RESULT_QUALITY_CODES = JSON.stringify(
  require('../../../config/fixtures/resultQuality.json')
)
process.env.RESULT_QUALITY_BITMASK_ENABLED = 'true'
require.extensions['.ts'] = (module, filename) => {
  const original = module.require.bind(module)
  module.require = (name) =>
    original(name.startsWith('@/') ? path.join(root, name.slice(2)) : name)
  module._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
}
const {
  decimalDifference,
  observationTooltip,
  tooltipPosition,
} = require('./tooltip.ts')
const constraints = [{ type: 'flagRange', min: 0, max: 10 }]
const row = {
  key: '17',
  id: 'exact',
  time: '2025-01-01T00:00:00.123456Z',
  ts: Date.parse('2025-01-01T00:00:00Z'),
  result: '1.234567890123456789',
  resultQuality: 15,
  scope: 'window',
}
const t = (key) => key

test('compact tooltip preserves decimal tokens, timezone and unchanged QC information once', () => {
  const html = observationTooltip(
    row,
    {},
    constraints,
    true,
    true,
    false,
    60,
    '°C',
    t
  )
  assert(html.includes('2025-01-01 01:00:00.123456+01:00'))
  assert.equal(html.split(row.result).length - 1, 1)
  assert.equal(html.split('qc.passed').length - 1, 2) // visible text plus accessible indicator label
  assert.equal(html.split('qc.not_reviewed').length - 1, 1)
  assert.equal(html.split('<code>15</code>').length - 1, 1)
  assert(!html.includes(' → '))
  assert.equal(
    observationTooltip(
      { ...row, key: 'gap-1' },
      {},
      constraints,
      true,
      true,
      false,
      0,
      '',
      t
    ),
    ''
  )
})
test('tooltip marks changed checks and raw flags without duplicating unchanged data/review state', () => {
  const drafts = {
    17: { result: '1.234567890123456790', resultQuality: 11, staleSlots: [] },
  }
  const html = observationTooltip(
    row,
    drafts,
    constraints,
    true,
    true,
    false,
    0,
    undefined,
    t
  )
  assert(html.includes('1.234567890123456789'))
  assert(html.includes('1.234567890123456790'))
  assert(html.includes('+0.000000000000000001'))
  assert(html.includes('qc.failed'))
  assert(html.includes('text-decoration:underline'))
  assert(html.includes('<code>15</code>'))
  assert(html.includes('<code>11</code>'))
  assert.equal(html.split('qc.not_reviewed').length - 1, 1)
  assert.equal(html.split('qc.data_state.raw').length - 1, 1)
})
test('exact decimal differences handle exponent, sign, zero and invalid inputs', () => {
  assert.equal(decimalDifference('0.3', '0.1'), '+0.2')
  assert.equal(decimalDifference('-1.2', '1.3'), '-2.5')
  assert.equal(decimalDifference('2e3', '1e2'), '+1900')
  assert.equal(decimalDifference('1.00', 1), '0')
  assert.equal(decimalDifference(null, 1), null)
  assert.equal(decimalDifference('1e999999', 1), null)
})
test('tooltip escapes observation fields and uses existing catalog and stale semantics', () => {
  const html = observationTooltip(
    { ...row, result: '<script>', resultQuality: 110 },
    {},
    constraints,
    true,
    true,
    false,
    0,
    '<img>',
    t
  )
  assert(!html.includes('<img>'))
  assert(html.includes('&lt;img&gt;'))
  assert(html.includes('Missing data'))
  const stale = observationTooltip(
    row,
    { 17: { result: row.result, resultQuality: 15, staleSlots: [1] } },
    constraints,
    true,
    true,
    false,
    0,
    undefined,
    t
  )
  assert(stale.includes('qc.needs_check'))
  assert(stale.includes('qc.verdict.stale'))
})

test('tooltip avoids inspected points and stays within narrow chart bounds', () => {
  assert.deepEqual(
    tooltipPosition([100, 200], [260, 180], [1000, 450]),
    [116, 110]
  )
  assert.deepEqual(
    tooltipPosition([950, 200], [260, 180], [1000, 450]),
    [674, 110]
  )
  assert.deepEqual(
    tooltipPosition([170, 300], [260, 180], [350, 450]),
    [40, 104]
  )
  assert.deepEqual(
    tooltipPosition([170, 100], [260, 180], [350, 450]),
    [40, 116]
  )
})

test('correction proposal tooltips retain exact decimal tokens without changing draft values', () => {
  const token = '1.234567890123456790'
  const html = observationTooltip(
    row,
    {},
    constraints,
    true,
    true,
    false,
    0,
    undefined,
    t,
    token
  )
  assert(html.includes('qc.workflow.proposed'))
  assert(html.includes(token))
  assert(html.includes(row.result))
})
