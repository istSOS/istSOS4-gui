/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
function load(filename) {
  const loaded = new Module(filename, module)
  loaded.filename = filename
  loaded.paths = module.paths
  loaded.require = (name) =>
    name === '@/features/qc/lib/timezone'
      ? load(path.resolve(__dirname, '../../qc/lib/timezone.ts'))
      : Module.prototype.require.call(loaded, name)
  loaded._compile(
    ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    filename
  )
  return loaded.exports
}
const { localQcHref, localQcSelection } = load(`${__dirname}/entry.ts`)
test('local entry preserves source, string Datastream key, interval precision and display offset without credentials', () => {
  const selection = {
    sourceId: 'remote',
    datastreamId: "station/a?'",
    start: '2025-01-01T00:00:00.123',
    end: '2025-12-31T23:59:00.456Z',
    utcOffset: 330,
  }
  const url = new URL(localQcHref(selection), 'http://gui.test')
  assert.equal(url.pathname, '/qc')
  assert.deepEqual(
    localQcSelection(Object.fromEntries(url.searchParams)),
    selection
  )
  assert.equal(url.searchParams.has('token'), false)
})
test('invalid or array query parameters cannot initialize an invalid interval or offset', () => {
  const result = localQcSelection({
    sourceId: ['a', 'b'],
    datastreamId: '1',
    start: 'bad',
    end: '2025-01-01',
    utcOffset: '7',
  })
  assert.deepEqual(result, {
    sourceId: '',
    datastreamId: '1',
    start: '',
    end: '',
    utcOffset: null,
  })
  assert.equal(
    localQcSelection({ start: '2026-01-01T00:00', end: '2025-01-01T00:00' })
      .start,
    ''
  )
})

test('local entry resolves a missing offset in the browser and preserves explicit offsets', () => {
  const selection = localQcSelection({})
  assert.equal(selection.utcOffset, null)
  assert.equal(localQcHref(selection), '/qc')
  assert.equal(localQcSelection({ utcOffset: '0' }).utcOffset, 0)
  assert.equal(localQcSelection({ utcOffset: '345' }).utcOffset, 345)
})
