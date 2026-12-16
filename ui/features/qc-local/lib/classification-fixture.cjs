/* eslint-disable @typescript-eslint/no-require-imports -- Cross-language functional fixture, not production code. */
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const root = path.resolve(__dirname, '../../..')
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
const { classifyQuality } = require('./view.ts')
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
process.stdout.write(
  JSON.stringify(classifyQuality(input.values, input.constraints, input.mode))
)
