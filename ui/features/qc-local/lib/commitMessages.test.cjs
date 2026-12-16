/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const { test } = require('node:test')
const ts = require('typescript')
function load(setting) {
  const filename = `${__dirname}/commitMessages.ts`
  const compiled = new Module(filename, module)
  compiled.filename = filename
  compiled.paths = module.paths
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  compiled._compile(
    `const process = {env: ${JSON.stringify(setting === undefined ? {} : { NEXT_PUBLIC_LOCAL_QC_COMBINED_MESSAGE_LIMIT: setting })}};\n${source}`,
    filename
  )
  return compiled.exports
}
const { operationMessageStatus } = load()
test('individual messages accept 120 printable ASCII bytes and reject 121 without truncation', () => {
  assert.deepEqual(operationMessageStatus('x'.repeat(120)), {
    bytes: 120,
    error: null,
    valid: true,
  })
  assert.deepEqual(operationMessageStatus('x'.repeat(121)), {
    bytes: 121,
    error: 'length',
    valid: false,
  })
})
test('UTF-8 byte counters expose Unicode and control characters rather than normalizing them', () => {
  assert.deepEqual(operationMessageStatus('café'), {
    bytes: 5,
    error: 'ascii',
    valid: false,
  })
  assert.deepEqual(operationMessageStatus('☃'), {
    bytes: 3,
    error: 'ascii',
    valid: false,
  })
  for (const text of ['x\ny', 'x\ry', '\tx', 'bad\x7f', 'bad\x00'])
    assert.equal(operationMessageStatus(text).error, 'ascii')
  assert.equal(operationMessageStatus('   ').error, 'required')
})
test('combined session policy is configurable and defaults to 512 bytes', () => {
  assert.equal(load().COMBINED_MESSAGE_LIMIT, 512)
  assert.equal(load('400').COMBINED_MESSAGE_LIMIT, 400)
  // Python configure rejects invalid deployment values instead of failing open.
  assert(Number.isNaN(load('invalid').COMBINED_MESSAGE_LIMIT))
})
