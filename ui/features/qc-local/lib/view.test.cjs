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
  exactRow,
  chartRows,
  classifyQuality: classifyFull,
  boundedDrafts,
  tableSelectionRange,
} = require('./view.ts')
const classifyQuality = (...args) =>
  classifyFull(...args).map(([code, label]) => [code, label])
const { qualityFlagDescription } = require('../../qc/lib/qualityFlags.ts')
const constraints = [{ type: 'flagRange', min: 0, max: 10 }]
test('table Shift-click adds only the rows rendered between the anchor and clicked row', () => {
  const page = ['9', '2', '8', '15'].map((key) => ({ key }))
  assert.deepEqual(tableSelectionRange(page, '15', '2'), ['2', '8', '15'])
  assert.deepEqual(tableSelectionRange(page, '7', '2'), ['2'])
  assert.deepEqual(tableSelectionRange(page, null, '2'), ['2'])
})
test('bounded views reuse quality decoding, including catalog precedence and unknown layouts', () => {
  assert.deepEqual(
    classifyQuality(
      [
        [1, '15'],
        [2, '11'],
        [3, '110'],
        [4, 'null'],
      ],
      constraints,
      'bitmask'
    ),
    [
      [1, 'pass'],
      [2, 'failed'],
      [3, 'unknown'],
      [4, 'none'],
    ]
  )
  assert.deepEqual(classifyQuality([[1, '15']], null, 'bitmask'), [
    [1, 'unknown'],
  ])
  assert.deepEqual(classifyQuality([[1, '15']], constraints, 'service'), [
    [1, 'unknown'],
  ])
  assert.equal(qualityFlagDescription(110), 'Missing data')
})
test('shared QC rows retain exact identifiers, numeric tokens and interval timestamps', () => {
  const fields = {
    '@iot.id': '9007199254740993',
    phenomenonTime: '"2025-01-01T00:00:00Z/2025-01-01T00:01:00Z"',
    result: '1.234567890123456789',
    resultQuality: '15',
  }
  const row = exactRow(fields, 45)
  assert.equal(row.id, '9007199254740993')
  assert.equal(row.result, '1.234567890123456789')
  assert.equal(row.ts, Date.parse('2025-01-01T00:01:00Z'))
  const view = chartRows(
    [
      [row.ts, 1.23, 45],
      [row.ts + 30000, null],
    ],
    [[45, fields, false]]
  )
  assert.deepEqual(view[0], row)
  assert.equal(view[1].result, null)
  assert.equal(view[1].key, 'gap-1')
})

test('filter predicates use the original failed/attention/validation semantics, including missing values', () => {
  const rows = classifyFull(
    [
      [1, '15'],
      [2, '11'],
      [3, '3'],
      [4, 'null'],
      [5, '47'],
      [6, '63'],
    ],
    constraints,
    'bitmask'
  )
  const info = Object.fromEntries(rows.map(([code, , data]) => [code, data]))
  assert.equal(info[1].passed, true)
  assert.equal(info[2].failed, true)
  assert.equal(info[3].pending, true)
  assert.equal(info[3].pendingMissing, false)
  assert.equal(info[4].not_reviewed, true)
  assert.equal(info[5].rejected, true)
  assert.equal(info[6].accepted, true)
  assert.equal(info[6].not_reviewed, false)
  assert.equal(
    classifyFull([[1, '310']], constraints, 'service')[0][2].failed,
    true
  )
})
test('bounded draft overlays preserve original values and expose native QC outcomes for comparison', () => {
  const row = exactRow(
    {
      id: '9007199254740993',
      phenomenonTime: '"2025-01-01T00:00:00Z"',
      result: '1.234567890123456789',
      resultQuality: '15',
    },
    2
  )
  const drafts = boundedDrafts([row], {
    2: {
      resultQualityToken: '11',
      staleSlots: [],
      outcomes: [{ slot: 1, state: 2, reason: 'Failed' }],
    },
  })
  assert.equal(row.resultQuality, '15')
  assert.equal(drafts['2'].resultQuality, '11')
  assert.equal(drafts['2'].result, row.result)
  assert.equal(drafts['2'].outcomes[0].reason, 'Failed')
})

test('correction drafts preserve exact working tokens while original rows remain immutable', () => {
  const row = exactRow(
    {
      '@iot.id': '9007199254740993',
      phenomenonTime: '"2025-01-01T00:00:00Z"',
      result: '1.234567890123456789',
      resultQuality: '15',
    },
    42
  )
  const draft = boundedDrafts([row], {
    42: {
      resultToken: '1.234567890123456790',
      resultQualityToken: '2',
      staleSlots: [1],
      outcomes: [],
    },
  })
  assert.equal(row.result, '1.234567890123456789')
  assert.equal(draft['42'].result, '1.234567890123456790')
  assert.equal(row.id, '9007199254740993')
})

test('automatic anchor QC eligibility reuses shared slot decoding independently of human verdict', () => {
  const results = classifyFull(
    [
      [1, '15'],
      [2, '3'],
      [3, '11'],
      [4, '63'],
      [5, '47'],
      [6, '110'],
      [7, 'null'],
    ],
    constraints,
    'bitmask'
  )
  assert.deepEqual(
    results.map(([, , info]) => info.automaticPassed),
    [true, false, false, true, true, false, false]
  )
  assert.equal(results[3][1], 'accepted')
  assert.equal(results[4][1], 'rejected')
})

test('review decoding is independent of automatic QC, including zero-check layouts', () => {
  const flags = classifyFull(
    [
      [1, '59'],
      [2, '47'],
      [3, '15'],
      [4, '110'],
      [0, 'null'],
    ],
    constraints,
    'bitmask'
  )
  assert.equal(flags[0][2].review, 'accepted')
  assert.equal(flags[0][2].automaticLabel, 'failed')
  assert.equal(flags[0][2].automaticPassed, false)
  assert.equal(flags[1][2].review, 'rejected')
  assert.equal(flags[1][2].automaticLabel, 'pass')
  assert.equal(flags[1][2].automaticPassed, true)
  assert.equal(flags[2][2].review, 'not_reviewed')
  assert.equal(flags[3][2].review, 'unknown')
  assert.equal(flags[4][2].review, 'not_reviewed')
  const empty = classifyFull([[1, '15']], [], 'bitmask')[0][2]
  assert.equal(empty.review, 'accepted')
  assert.equal(empty.automaticPassed, false)
})
