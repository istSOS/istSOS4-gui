/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const ts = require('typescript')

test('serves the existing SheetJS browser library and includes it in standalone deployment', async () => {
  const filename = path.join(__dirname, 'route.ts')
  const route = new Module(filename, module)
  route.filename = filename
  route.paths = module.paths
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(
      'import.meta.url',
      'require("node:url").pathToFileURL(__filename).href'
    )
  route._compile(
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    filename
  )
  const response = await route.exports.GET()
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Type'), /javascript/)
  const code = await response.text()
  const context = vm.createContext({})
  vm.runInContext(code, context)
  assert.equal(context.XLSX.version, require('xlsx').version)
  const config = require('../../../../../next.config.js')
  assert.ok(
    config.outputFileTracingIncludes['/api/qc/local/xlsx-library'].includes(
      './node_modules/xlsx/dist/xlsx.full.min.js'
    )
  )
})
