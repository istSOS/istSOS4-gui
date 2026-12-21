/* eslint-disable @typescript-eslint/no-require-imports -- Load the TypeScript helper without a bundler. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

const loaded = { exports: {} }
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(path.resolve(__dirname, 'aggregateResolution.ts'), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    }
  ).outputText,
  { module: loaded, exports: loaded.exports, Date, Number }
)
const { autoAggregateInterval, longerAggregateInterval } = loaded.exports

const DAY = 86400000
const window = (days) => [
  new Date(0).toISOString(),
  new Date(days * DAY).toISOString(),
]

test('auto keeps raw data for short windows and coarsens with the window', () => {
  for (const [days, expected] of [
    [1, null],
    [2, null],
    [7, 'PT10M'],
    [30, 'PT1H'],
    [365, 'P1D'],
    [5 * 365, 'P1M'],
    [30 * 365, 'P1Y'],
  ])
    assert.equal(
      autoAggregateInterval(...window(days)),
      expected,
      `${days} days`
    )
})

test('a missing or invalid window means raw data', () => {
  assert.equal(autoAggregateInterval(null, null), null)
  assert.equal(autoAggregateInterval('x', '2025-01-01T00:00:00Z'), null)
})

test('a skipped interval moves to the next longer one, then stops', () => {
  assert.equal(longerAggregateInterval('PT10M'), 'PT1H')
  assert.equal(longerAggregateInterval('P1M'), 'P1Y')
  assert.equal(longerAggregateInterval('P1Y'), null)
})
