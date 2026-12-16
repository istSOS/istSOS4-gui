/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
const stateCells = []
let stateOverrides = new Map()
function compile(filename, mock = {}) {
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = module.paths
  loaded.require = (name) => {
    if (name === 'react')
      return {
        useEffect() {},
        useMemo: (compute) => compute(),
        useRef: (value) => ({ current: value }),
        useState: (value) => {
          value = stateOverrides.has(stateCells.length)
            ? stateOverrides.get(stateCells.length)
            : value
          const cell = { value }
          stateCells.push(cell)
          return [
            value,
            (next) => {
              cell.value = typeof next === 'function' ? next(cell.value) : next
            },
          ]
        },
      }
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

const mocks = {
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '@/features/qc/components/QcButton': { default: Button },
  '@heroui/popover': {
    Popover: () => null,
    PopoverContent: () => null,
    PopoverTrigger: () => null,
  },
}
const Navigator = compile(
  path.join(__dirname, 'CorrectionNavigator.tsx'),
  mocks
).default
const Toolbar = compile(
  path.join(__dirname, 'CorrectionToolbar.tsx'),
  mocks
).default
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)]
}
test('correction navigation starts in unrestricted browse mode with seven-day context and no selection side effects', () => {
  const requests = []
  const all = nodes(
    Navigator({
      navigation: null,
      disabled: false,
      utcOffset: 0,
      onNavigate: (p) => requests.push(p),
      onSelectFocus: () => assert.fail('implicit selection'),
    })
  )
  const mode = all.find((n) => n.type === 'select')
  assert.equal(mode.props.value, 'browse')
  const first = all.find(
    (n) => n.type === Button && n.props.children === 'qc.local.nav_first'
  )
  first.props.onPress()
  assert.deepEqual(requests, [
    {
      mode: 'browse',
      category: 'failed',
      duration: 604800000,
      overlap: 0,
      action: 'first',
    },
  ])
})
test('correction eligibility depends on selection, not automatic quality status', () => {
  const requests = []
  const render = (selected) =>
    nodes(
      Toolbar({
        selected,
        modified: 0,
        disabled: false,
        preview: null,
        onRequest: (type, payload) => requests.push({ type, payload }),
      })
    )
  const preview = render(1).find(
    (n) =>
      n.type === Button && n.props.children === 'qc.local.preview_correction'
  )
  assert.equal(preview.props.isDisabled, false)
  preview.props.onPress()
  assert.equal(requests[0].type, 'correction_preview')
  assert.equal(requests[0].payload.operation, 'set')
  const set = render(0).find(
    (n) => n.type === Button && n.props.children === 'qc.local.correction_set'
  )
  assert.equal(set.props.isDisabled, true)
})

test('all correction operations open the same compact native configuration dialog', () => {
  stateCells.length = 0
  const all = nodes(
    Toolbar({
      selected: 1,
      modified: 1,
      disabled: false,
      preview: null,
      onRequest() {},
    })
  )
  assert(all.some((node) => node.type === 'dialog'))
  for (const operation of [
    'set',
    'offset',
    'calibrate',
    'interpolate',
    'drift',
    'missing',
    'reject',
    'restore',
  ]) {
    const button = all.find(
      (node) =>
        node.type === Button &&
        node.props.children === `qc.local.correction_${operation}`
    )
    assert.equal(button.props.isDisabled, false)
    button.props.onPress()
    assert.equal(stateCells[0].value, operation)
  }
})

test('drift opens at the selection, keeps manual bounds across models and restores current bounds', () => {
  const requests = []
  const selectionInterval = [
    '2025-01-01T00:01:07.123456789Z',
    '2025-01-01T00:05:14Z',
  ]
  const render = (overrides = {}) => {
    stateCells.length = 0
    return nodes(
      Toolbar({
        selected: 3,
        modified: 0,
        disabled: false,
        utcOffset: 60,
        selectionInterval,
        selectionRevision: 7,
        preview: null,
        onRequest: (...args) => requests.push(args),
        ...overrides,
      })
    )
  }
  const button = (all, key) =>
    all.find((node) => node.type === Button && node.props.children === key)
  const inputs = (all) =>
    all.filter(
      (node) => node.type === 'input' && node.props.type === 'datetime-local'
    )
  const save = () => {
    stateOverrides = new Map(
      stateCells.map(({ value }, index) => [index, value])
    )
  }
  try {
    assert.equal(
      button(render({ selected: 0 }), 'qc.local.correction_drift').props
        .isDisabled,
      true
    )
    button(render(), 'qc.local.correction_drift').props.onPress()
    save()
    let all = render()
    assert.deepEqual(
      inputs(all).map((node) => node.props.value),
      ['2025-01-01T01:01:07.123', '2025-01-01T01:05:14.000']
    )
    inputs(all)[1].props.onChange({ target: { value: '2025-01-01T01:04:00' } })
    save()
    for (const [model, parameter] of [
      ['exponential', 'curvature'],
      ['quadratic', 'midpoint'],
    ]) {
      render()
        .find((node) => node.type === 'select')
        .props.onChange({ target: { value: model } })
      save()
      all = render()
      assert.equal(inputs(all)[1].props.value, '2025-01-01T01:04:00.000')
      assert.ok(
        all.some(
          (node) => node.props['aria-label'] === `qc.local.drift_${parameter}`
        )
      )
      assert.equal(
        button(all, 'qc.local.preview_correction').props.isDisabled,
        true
      )
    }
    const updated = ['2025-01-01T00:02:00Z', '2025-01-01T00:06:00Z']
    button(
      render({ selectionInterval: updated }),
      'qc.local.drift_use_selection'
    ).props.onPress()
    save()
    const parameters = {
      start: updated[0],
      end: updated[1],
      model: 'quadratic',
      initial: '0',
      final: '0',
      midpoint: '0',
    }
    all = render({
      selectionInterval: updated,
      driftDefinition: {
        key: JSON.stringify([7, null, parameters]),
        targets: 3,
        curve: [0.5, 0.5],
        compensation: '-8.1234567890123456789',
        segments: 2,
        endpoints: {
          initial: {
            status: 'available',
            draft: '10',
            expected: '10',
            targeted: true,
          },
          final: {
            status: 'available',
            draft: '18.1234567890123456789',
            targeted: true,
          },
        },
      },
    })
    assert.deepEqual(
      inputs(all).map((node) => node.props.value),
      ['2025-01-01T01:02:00.000', '2025-01-01T01:06:00.000']
    )
    assert.ok(all.some((node) => node.type === 'polyline'))
    assert.deepEqual(requests, [])
    assert.ok(
      all.some((node) => node.props.children === 'qc.local.drift_discontinuous')
    )
    button(all, 'qc.local.drift_compensate').props.onPress()
    save()
    parameters.final = '-8.1234567890123456789'
    all = render({
      selectionInterval: updated,
      driftDefinition: {
        key: JSON.stringify([7, null, parameters]),
        targets: 3,
        curve: [1, 0],
      },
    })
    assert.equal(
      all.find((node) => node.props['aria-label'] === 'qc.local.drift_final')
        .props.value,
      parameters.final
    )
    assert.deepEqual(requests, [])
    button(all, 'qc.local.preview_correction').props.onPress()
    assert.deepEqual(requests, [
      ['correction_preview', { operation: 'drift', parameters }],
    ])
  } finally {
    stateOverrides = new Map()
    stateCells.length = 0
  }
})

test('correction Apply carries the generated or customized operation message and rejects blank text', () => {
  const requests = []
  const preview = {
    operation: 'set',
    parameters: { value: '5' },
    affected: 1,
    skipped: 0,
    reasons: {},
    current: {},
    proposed: {},
    revalidation: 1,
    conservativeSlots: [],
    commitMessage: 'Set value to 5 after maintenance',
  }
  const render = (commitMessage) =>
    nodes(
      Toolbar({
        selected: 1,
        modified: 0,
        disabled: false,
        preview: { ...preview, commitMessage },
        onRequest: (type, payload) => requests.push({ type, payload }),
      })
    )
  const all = render(preview.commitMessage)
  const input = all.find(
    (node) =>
      node.type === 'textarea' &&
      node.props['aria-label'] === 'qc.local.operation_message'
  )
  assert.equal(input.props.value, preview.commitMessage)
  const apply = all.find(
    (node) => node.type === Button && node.props.children === 'general.apply'
  )
  assert.equal(apply.props.isDisabled, false)
  apply.props.onPress()
  assert.deepEqual(requests, [
    {
      type: 'apply_correction',
      payload: { commit_message: preview.commitMessage },
    },
  ])
  assert(
    all.some(
      (node) =>
        node.props?.['aria-live'] === 'polite' &&
        JSON.stringify(node.props.children).includes('120')
    )
  )
  for (const value of ['x'.repeat(121), 'café', 'bad\nmessage']) {
    assert.equal(
      render(value).find(
        (node) =>
          node.type === Button && node.props.children === 'general.apply'
      ).props.isDisabled,
      true
    )
  }
  const blank = render('  ').find(
    (node) => node.type === Button && node.props.children === 'general.apply'
  )
  assert.equal(blank.props.isDisabled, true)
})

test('interpolation defaults to unrestricted finite anchors and an optional disabled gap limit', () => {
  stateCells.length = 0
  stateOverrides = new Map([[0, 'interpolate']])
  try {
    const requests = []
    const all = nodes(
      Toolbar({
        selected: 2,
        modified: 0,
        disabled: false,
        preview: null,
        onRequest: (type, payload) => requests.push({ type, payload }),
      })
    )
    const checkbox = all.find(
      (n) => n.type === 'input' && n.props.type === 'checkbox'
    )
    assert.equal(checkbox.props.checked, false)
    const gap = all.find(
      (n) =>
        n.type === 'input' &&
        n.props['aria-label'] === 'qc.local.max_gap_seconds'
    )
    assert.equal(gap.props.value, '')
    const preview = all.find(
      (n) =>
        n.type === Button && n.props.children === 'qc.local.preview_correction'
    )
    preview.props.onPress()
    assert.deepEqual(requests, [
      {
        type: 'correction_preview',
        payload: {
          operation: 'interpolate',
          parameters: {
            max_gap_seconds: null,
            qc_passed_only: false,
            anchors: [],
          },
        },
      },
    ])
  } finally {
    stateOverrides = new Map()
  }
})

test('interpolation preview shows exact anchors, shared quality labels and human durations without internal parameters', () => {
  const preview = {
    operation: 'interpolate',
    parameters: {
      anchors: [],
      anchor_mode: 'automatic',
      max_gap_seconds: '3600',
      qc_passed_only: false,
    },
    commitMessage: 'Interpolate; nearest finite anchors',
    affected: 2,
    skipped: 0,
    reasons: {},
    current: {},
    proposed: {},
    revalidation: 2,
    conservativeSlots: [],
    interpolation: {
      anchorMode: 'automatic',
      qcPassedOnly: false,
      maxGap: {
        seconds: '3600',
        duration: { days: 0, hours: 1, minutes: 0, seconds: '0' },
      },
      intervals: [
        {
          left: {
            time: '2025-01-01T00:10:00Z',
            value: '10.123456789012345678901',
            quality: 'partial',
            pending: true,
          },
          right: {
            time: '2025-01-01T00:40:00Z',
            value: '100',
            quality: 'failed',
            pending: false,
          },
          gap: {
            seconds: '1800',
            duration: { days: 0, hours: 0, minutes: 30, seconds: '0' },
          },
          reason: 'gap_too_large',
          count: 2,
        },
      ],
      omittedObservations: 0,
    },
  }
  const tree = Toolbar({
    selected: 2,
    modified: 0,
    disabled: false,
    preview,
    onRequest() {},
  })
  const content = (node) =>
    typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : node && typeof node === 'object'
        ? [node.props?.children].flat(Infinity).map(content).join(' ')
        : ''
  const text = content(tree)
  for (const value of [
    '2025-01-01T00:10:00Z',
    '2025-01-01T00:40:00Z',
    '10.123456789012345678901',
    '100',
    'qc.verdict.partial',
    'qc.verdict.failed',
    'qc.local.anchor_pending',
    '30 qc.local.duration_minutes',
    '1 qc.local.duration_hours',
    'qc.local.skip_gap_too_large',
  ])
    assert(text.includes(value), value)
  for (const value of [
    'anchors=[]',
    'anchor_mode',
    'qc_passed_only',
    'max_gap_seconds=',
  ])
    assert(!text.includes(value), value)
  preview.interpolation.maxGap = null
  assert(
    content(
      Toolbar({
        selected: 2,
        modified: 0,
        disabled: false,
        preview,
        onRequest() {},
      })
    ).includes('qc.local.no_gap_limit')
  )
})

test('reference manager limits slots, excludes primary, and wires visibility and removal', () => {
  stateCells.length = 0
  const Manager = compile(
    path.join(__dirname, 'ReferenceDatastreams.tsx'),
    mocks
  ).default
  const references = [
    {
      slot: 'ref1',
      sourceId: 's',
      id: '2',
      name: 'Reference',
      unit: 'C',
      count: 5,
      invalidTimestamps: 0,
      duplicateObservations: 0,
    },
  ]
  const removed = [],
    visible = []
  const all = nodes(
    Manager({
      options: [
        { sourceId: 's', id: '1' },
        { sourceId: 's', id: '2' },
        { sourceId: 's', id: '3', name: 'Other' },
      ],
      references,
      visible: {},
      disabled: false,
      primaryIndex: 0,
      onAdd() {},
      onRemove: (s) => removed.push(s),
      onVisible: (...args) => visible.push(args),
    })
  )
  assert.equal(all.filter((n) => n.type === 'option').length, 2)
  all
    .find((n) => n.type === 'input')
    .props.onChange({ target: { checked: false } })
  all
    .find(
      (n) =>
        n.type === Button && n.props.children === 'qc.local.reference_remove'
    )
    .props.onPress()
  assert.deepEqual(visible, [['ref1', false]])
  assert.deepEqual(removed, ['ref1'])
  stateCells.length = 0
  const full = nodes(
    Manager({
      options: [],
      references: [...references, { ...references[0], slot: 'ref2', id: '3' }],
      visible: {},
      disabled: false,
      primaryIndex: 0,
    })
  )
  assert.equal(full.find((n) => n.type === 'select').props.disabled, true)
})
test('reference correction uses worker preview with primary excluded, exact alignment and no implicit gap', () => {
  stateCells.length = 0
  stateOverrides = new Map([
    [0, 'reference_mean'],
    [4, ['ref1']],
  ])
  try {
    const requests = []
    const all = nodes(
      Toolbar({
        selected: 2,
        modified: 0,
        disabled: false,
        preview: null,
        references: [
          {
            slot: 'ref1',
            name: 'Reference',
            id: '2',
            sourceId: 's',
            unit: 'C',
          },
        ],
        onRequest: (...args) => requests.push(args),
      })
    )
    assert.ok(
      all.some(
        (n) =>
          n.type === 'input' &&
          n.props.type === 'checkbox' &&
          n.props.checked === false
      )
    )
    all
      .find(
        (n) =>
          n.type === Button &&
          n.props.children === 'qc.local.preview_correction'
      )
      .props.onPress()
    assert.equal(requests[0][0], 'correction_preview')
    assert.deepEqual(requests[0][1].parameters, {
      references: ['ref1'],
      alignment: 'exact',
      tolerance_seconds: '',
      max_gap_seconds: null,
      include_primary: false,
      min_inputs: '1',
      qc_passed_only: false,
      factor: '1',
      offset: '0',
    })
  } finally {
    stateOverrides = new Map()
  }
})

test('human review toolbar keeps selected and bulk scopes explicit and uses atomic preview', () => {
  stateCells.length = 0
  const requests = []
  const all = nodes(
    Toolbar({
      mode: 'review',
      visibleInterval: { start: 100, end: 200 },
      selected: 0,
      modified: 0,
      disabled: false,
      preview: null,
      onRequest: (...args) => requests.push(args),
    })
  )
  assert.equal(
    all.find(
      (n) =>
        n.type === Button && n.props.children === 'qc.local.review_accepted'
    ).props.isDisabled,
    true
  )
  assert.ok(
    !all.some(
      (n) => n.type === Button && n.props.children === 'qc.local.correction_set'
    )
  )
  all
    .find(
      (n) =>
        n.type === Button &&
        n.props.children === 'qc.local.review_all_non_missing'
    )
    .props.onPress()
  all
    .find(
      (n) =>
        n.type === Button &&
        n.props.children === 'qc.local.review_automatic_passed'
    )
    .props.onPress()
  assert.ok(
    !all.some(
      (n) =>
        n.type === Button &&
        ['qc.local.review_visible', 'qc.local.review_next'].includes(
          n.props.children
        )
    )
  )
  assert.deepEqual(requests, [
    [
      'correction_preview',
      {
        operation: 'human_review',
        parameters: {
          state: 'accepted',
          scope: 'all_non_missing',
          advance: false,
        },
      },
    ],
    [
      'correction_preview',
      {
        operation: 'human_review',
        parameters: {
          state: 'accepted',
          scope: 'automatic_passed',
          advance: false,
        },
      },
    ],
  ])
})
test('accepting explicit failed QC needs extra confirmation and a valid existing commit message', () => {
  const preview = {
    operation: 'human_review',
    parameters: { state: 'accepted', scope: 'selected' },
    affected: 2,
    skipped: 0,
    reasons: {},
    current: {},
    proposed: {},
    revalidation: 0,
    conservativeSlots: [],
    commitMessage: 'Human accepted',
    review: {
      state: 'accepted',
      scope: 'selected',
      targets: 2,
      pending: 1,
      overrides: 2,
      advance: false,
    },
  }
  stateCells.length = 0
  let all = nodes(
    Toolbar({
      mode: 'review',
      selected: 2,
      modified: 0,
      disabled: false,
      preview,
      onRequest() {},
    })
  )
  assert.equal(
    all.find((n) => n.type === Button && n.props.children === 'general.apply')
      .props.isDisabled,
    true
  )
  assert.ok(all.some((n) => n.props?.role === 'alert'))
  all
    .find((n) => n.type === 'input' && n.props.type === 'checkbox')
    .props.onChange({ target: { checked: true } })
  const confirmed = stateCells.findIndex((c) => c.value === preview)
  stateCells.length = 0
  stateOverrides = new Map([[confirmed, preview]])
  try {
    const requests = []
    all = nodes(
      Toolbar({
        mode: 'review',
        selected: 2,
        modified: 0,
        disabled: false,
        preview,
        onRequest: (...args) => requests.push(args),
      })
    )
    const apply = all.find(
      (n) => n.type === Button && n.props.children === 'general.apply'
    )
    assert.equal(apply.props.isDisabled, false)
    apply.props.onPress()
    assert.deepEqual(requests, [
      ['apply_correction', { commit_message: 'Human accepted' }],
    ])
  } finally {
    stateOverrides = new Map()
  }
})
test('human review overview selects by state without filtering and scope changes do not select', () => {
  const Overview = compile(
    path.join(__dirname, 'QualityOverview.tsx'),
    mocks
  ).default
  const selected = [],
    scopes = []
  const all = nodes(
    Overview({
      human: true,
      overview: {
        total: 4,
        counts: {},
        changed: 0,
        reviewCounts: { accepted: 1, rejected: 1, not_reviewed: 2 },
      },
      scope: 'all',
      disabled: false,
      onScope: (s) => scopes.push(s),
      onSelect: (s) => selected.push(s),
    })
  )
  all
    .find((n) => n.type === 'select')
    .props.onChange({ target: { value: 'visible' } })
  assert.deepEqual(scopes, ['visible'])
  assert.deepEqual(selected, [])
  all.find((n) => n.type === 'button' && n.key === 'rejected').props.onClick()
  assert.deepEqual(selected, ['review_rejected'])
})

test('inspection date navigation retains configured timezone without modifying selection', () => {
  stateCells.length = 0
  stateOverrides = new Map([[5, '2025-01-01T00:00:00Z']])
  try {
    const requests = []
    const all = nodes(
      Navigator({
        navigation: null,
        disabled: false,
        utcOffset: 60,
        onNavigate: (p) => requests.push(p),
        onSelectFocus: () => assert.fail('implicit selection'),
      })
    )
    assert.equal(
      all.find((n) => n.type === 'input' && n.props.type === 'datetime-local')
        .props.value,
      '2025-01-01T01:00:00.000'
    )
    all
      .find(
        (n) => n.type === Button && n.props.children === 'qc.local.go_to_date'
      )
      .props.onPress()
    assert.equal(requests[0].at, Date.parse('2025-01-01T00:00:00Z'))
    assert.equal(requests[0].action, 'date')
  } finally {
    stateOverrides = new Map()
  }
})

test('Review & Commit shows Python-derived unique upload counts, bounded groups and disabled persistence', () => {
  stateCells.length = 0
  const Final = compile(path.join(__dirname, 'ReviewCommit.tsx'), mocks).default
  const requests = [],
    exports = []
  const counts = {
    total: 100,
    upload: 2,
    unchanged: 98,
    groups: 1,
    numerical: 1,
    automatic: 2,
    human: 2,
    dataState: 1,
    otherQuality: 0,
    pending: 0,
    invalidMessages: 0,
  }
  const all = nodes(
    Final({
      summary: {
        primary: { id: '1', sourceId: 's', name: 'Temperature' },
        interval: ['2025-01-01Z', '2025-12-31Z'],
        counts,
        readiness: {
          messages: true,
          qc: true,
          projection: true,
          groups: true,
          identifiers: true,
          uniqueIdentifiers: true,
          payload: true,
        },
        payloadErrors: [],
        revision: 1,
        operations: 1,
      },
      groups: {
        rows: [
          {
            id: 0,
            message: 'Human accepted',
            count: 2,
            percentage: 100,
            valid: true,
          },
        ],
        offset: 0,
        total: 1,
        revision: 1,
      },
      operations: {
        rows: [
          {
            id: 0,
            operation: 'human_review',
            message: 'Human accepted',
            count: 2,
          },
        ],
        offset: 0,
        total: 1,
        revision: 1,
      },
      observations: null,
      disabled: false,
      utcOffset: 0,
      onRequest: (...args) => requests.push(args),
      onExport: (mode) => exports.push(mode),
    })
  )
  assert.equal(
    all.find(
      (n) => n.type === Button && n.props.children === 'qc.local.commit_button'
    ).props.isDisabled,
    true
  )
  all
    .find(
      (n) =>
        n.type === Button &&
        n.props.children === 'qc.local.commit_export_modified'
    )
    .props.onPress()
  all
    .find(
      (n) =>
        n.type === Button &&
        n.props.children === 'qc.local.commit_export_complete'
    )
    .props.onPress()
  assert.deepEqual(exports, ['modified', 'complete'])
  all
    .find((n) => n.type === 'button' && n.props.children === 'Human accepted')
    .props.onClick()
  assert.deepEqual(requests, [
    ['commit_observations', { group: 0, offset: 0, limit: 25 }],
  ])
  const editor = all.find(
    (n) => typeof n.type === 'function' && n.props.operation?.id === 0
  )
  stateCells.length = 0
  const editorNodes = nodes(editor.type(editor.props))
  const save = editorNodes.find(
    (n) => n.type === Button && n.props.children === 'general.save'
  )
  assert.equal(save.props.isDisabled, true)
  const text = editorNodes.find((n) => n.type === 'input')
  text.props.onChange({ target: { value: 'Operator verified' } })
  stateOverrides = new Map([[0, 'Operator verified']])
  stateCells.length = 0
  try {
    const updated = nodes(editor.type(editor.props))
    updated
      .find((n) => n.type === Button && n.props.children === 'general.save')
      .props.onPress()
    assert.deepEqual(requests.at(-1), [
      'edit_operation_message',
      { operation_id: 0, text: 'Operator verified' },
    ])
  } finally {
    stateOverrides = new Map()
  }
})

test('Review & Commit can render before the summary and retry preparation when idle', () => {
  const Review = compile(path.join(__dirname, 'ReviewCommit.tsx'), mocks).default
  const requests = []
  const renderButtons = (disabled) => {
    stateCells.length = 0
    return nodes(
      Review({
        summary: null,
        groups: null,
        operations: null,
        observations: null,
        disabled,
        utcOffset: 0,
        onRequest: (...args) => requests.push(args),
        onCommit() {},
        onExport() {},
      })
    ).filter((node) => node.type === Button)
  }

  assert.deepEqual(renderButtons(true), [])
  const idleButtons = renderButtons(false)
  assert.deepEqual(
    idleButtons.map((button) => button.props.children),
    ['qc.local.commit_title']
  )
  idleButtons[0].props.onPress()
  assert.deepEqual(requests, [['prepare_commit']])
})

test('versioned commit requires acknowledgment and explicit pending-QC override', () => {
  const Final = compile(path.join(__dirname, 'ReviewCommit.tsx'), mocks).default
  const calls = []
  const props = {
    summary: {
      primary: { id: '1', sourceId: 's', name: 'Temperature' },
      interval: [],
      counts: {
        total: 2,
        upload: 2,
        unchanged: 0,
        groups: 1,
        batches: 1,
        pending: 1,
        numerical: 0,
        automatic: 0,
        human: 2,
        dataState: 0,
        otherQuality: 0,
        invalidMessages: 0,
      },
      readiness: { projection: true, messages: true, payload: true, qc: false },
      payloadErrors: [],
      operations: 0,
    },
    groups: null,
    operations: null,
    observations: null,
    disabled: false,
    utcOffset: 0,
    onRequest() {},
    onExport() {},
    onCommit: (...args) => calls.push(args),
  }
  const render = (overrides = []) => {
    stateCells.length = 0
    stateOverrides = new Map(overrides)
    return nodes(Final(props))
  }
  try {
    const initial = render()
    assert.ok(initial.some((n) => n.props.children?.includes?.('qc.local.commit_pending_count')))
    assert.equal(initial.some((n) => n.props.children?.includes?.('qc.local.commit_ready_qc')), false)
    const commit = initial.find(
      (n) => n.type === Button && n.props.children === 'qc.local.commit_button'
    )
    assert.equal(commit.props.isDisabled, false)
    props.summary.readiness.payload = false
    props.summary.counts.invalidPayloads = 1
    props.summary.payloadErrors = [{ id: '9007199254740993', reason: 'Result is outside the finite float8 range' }]
    const blocked = render()
    assert.equal(blocked.find((n) => n.type === Button && n.props.children === 'qc.local.commit_button').props.isDisabled, true)
    assert.ok(blocked.some((n) => n.type === 'li' && n.props.children.includes('9007199254740993')))
    props.summary.readiness.payload = true
    props.summary.payloadErrors = []
    render()
      .find((n) => n.type === Button && n.props.children === 'qc.local.commit_button')
      .props.onPress()
    assert.equal(stateCells[1].value, 'start')
    const applyButton = (all) =>
      all.find((n) => n.type === Button && n.props.children === 'general.apply')
    assert.equal(applyButton(render([[1, 'start']])).props.isDisabled, true)
    assert.equal(
      applyButton(
        render([
          [1, 'start'],
          [3, true],
        ])
      ).props.isDisabled,
      true
    )
    const ready = applyButton(
      render([
        [1, 'start'],
        [2, true],
        [3, true],
      ])
    )
    assert.equal(ready.props.isDisabled, false)
    ready.props.onPress()
    assert.deepEqual(calls, [
      ['start', { allow_pending: true, acknowledge_race: true }],
    ])
    props.upload = {
      locked: true,
      phase: 'paused',
      initial: 2,
      confirmed: 0,
      reconciled: 0,
      remaining: 2,
      safe: 0,
      failed: 0,
      uncertain: 2,
      conflicts: 0,
      percentage: 0,
      groups: 1,
      completedGroups: 0,
      batch: 1,
      batches: 1,
      group: 1,
      message: 'Human accepted',
      prepared: 2,
      error: '',
      errors: [],
    }
    const frozen = render()
    assert.equal(
      frozen.find(
        (n) =>
          n.type === Button && n.props.children === 'qc.local.commit_button'
      ).props.isDisabled,
      true
    )
    assert.equal(
      frozen.find(
        (n) =>
          n.type === Button && n.props.children === 'qc.local.upload_finish'
      ).props.isDisabled,
      true
    )
  } finally {
    stateOverrides = new Map()
    stateCells.length = 0
  }
})
