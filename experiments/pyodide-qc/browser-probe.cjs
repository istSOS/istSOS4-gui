// Node 22+, real Chrome with --headless --remote-debugging-port=9227.
const fs = require('node:fs')
const assert = require('node:assert/strict')
async function main() {
  const tabs = await (await fetch('http://127.0.0.1:9227/json')).json()
  const tab = tabs.find((item) => item.type === 'page')
  assert(tab, 'No Chrome page available')
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data)
    if (pending.has(message.id)) {
      const {resolve, reject} = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) reject(new Error(JSON.stringify(message.error)))
      else resolve(message.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, {resolve, reject}); socket.send(JSON.stringify({id, method, params}))
  })
  const evaluate = async (expression) => (await send('Runtime.evaluate', {expression, returnByValue: true})).result.value
  try {
    const benchmarks = process.argv.includes('--benchmarks')
    await send('Network.enable')
    await send('Network.setCacheDisabled', {cacheDisabled: true})
    await send('Page.navigate', {url: 'http://127.0.0.1:8765/experiments/pyodide-qc/probe.html?autorun' + (benchmarks ? '&benchmarks' : '')})
    let count = 0
    const deadline = Date.now() + 1800_000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const state = await evaluate('({events: window.probeEvents || [], done: window.probeDone, metrics: window.probeMetrics})')
      for (const event of state.events.slice(count)) console.log(JSON.stringify(event))
      count = state.events.length
      if (!state.done) continue
      const version = await send('Browser.getVersion')
      const report = {capturedAt: new Date().toISOString(), browser: version, ...state}
      if (benchmarks && !state.events.some((e) => e.stage === 'error')) {
        await evaluate('window.cancelDuringWork()')
        await new Promise((resolve) => setTimeout(resolve, 750))
        const after = await evaluate('({events: window.probeEvents, metrics: window.probeMetrics})')
        report.cancellation = after.events.slice(count)
        report.metrics = after.metrics
      }
      fs.writeFileSync(process.argv[2] || '/tmp/pyodide-qc-result.json', JSON.stringify(report, null, 2) + '\n')
      assert.equal(state.events.find((event) => event.stage === 'runtime-ready')?.detail.version, '0.29.3')
      assert.equal(state.events.find((event) => event.stage === 'versions')?.detail.pandas, '2.3.3')
      assert(!state.events.some((event) => event.stage === 'error'), 'Worker error: see result artifact')
      assert(state.events.some((event) => event.stage === 'equivalence-passed'), 'Scientific equivalence did not pass')
      if (benchmarks) {
        assert.equal(state.events.filter((event) => event.stage === 'result' && event.detail.operation === 'create').length, 3)
        assert(report.cancellation.some((event) => event.stage === 'progress'), 'No work was started before cancellation')
        assert(report.cancellation.some((event) => event.stage === 'cancelled'), 'Cancellation was not observed')
      }
      return
    }
    throw new Error('Worker test timed out after 30 minutes')
  } finally { socket.close() }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
