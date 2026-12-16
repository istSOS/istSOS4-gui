// Node 22+. Chrome: CDP on 9227; Firefox: WebDriver BiDi on 9228.
// Both run the same standalone smoke page and its real dedicated worker.
const fs = require('node:fs')
const assert = require('node:assert/strict')

async function main() {
  const browser = process.argv[2]
  assert(['chrome', 'firefox'].includes(browser), 'Usage: node smoke-probe.cjs chrome|firefox output.json')
  const endpoint = browser === 'chrome'
    ? (await (await fetch('http://127.0.0.1:9227/json')).json()).find((tab) => tab.type === 'page')?.webSocketDebuggerUrl
    : 'ws://127.0.0.1:9228/session'
  assert(endpoint, 'No browser page available')
  const socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error || message.type === 'error') request.reject(new Error(JSON.stringify(message)))
    else request.resolve(message.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id
    const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('Protocol timeout: ' + method)) }, 30000)
    pending.set(requestId, { resolve, reject, timer })
    socket.send(JSON.stringify({ id: requestId, method, params }))
  })
  let context
  try {
    if (browser === 'firefox') {
      await send('session.new', { capabilities: {} })
      context = (await send('browsingContext.create', { type: 'tab' })).context
    }
    const url = 'http://127.0.0.1:8765/experiments/pyodide-qc/smoke.html?autorun'
    await send(browser === 'chrome' ? 'Page.navigate' : 'browsingContext.navigate', browser === 'chrome' ? { url } : { context, url, wait: 'complete' })
    const deadline = Date.now() + 300000
    let count = 0
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const expression = 'JSON.stringify({done: window.smokeDone, result: window.smokeResult})'
      const response = browser === 'chrome'
        ? await send('Runtime.evaluate', { expression, returnByValue: true })
        : await send('script.evaluate', { expression, target: { context }, awaitPromise: false })
      assert(!response.exceptionDetails && response.type !== 'exception', JSON.stringify(response))
      const state = JSON.parse(response.result.value)
      for (const event of (state.result?.events || []).slice(count)) console.log(browser, event.stage, event.elapsedMs ?? '')
      count = state.result?.events.length || 0
      if (!state.done) continue
      fs.writeFileSync(process.argv[3] || `/tmp/pyodide-qc-smoke-${browser}.json`, JSON.stringify(state.result, null, 2) + '\n')
      assert(state.result.passed, 'Smoke test failed: see the saved browser result')
      const detail = state.result.events.find((event) => event.stage === 'smoke-passed')?.detail
      assert.equal(detail?.rows, 512)
      assert.equal(detail?.checks.length, 7)
      assert(detail?.historical.nativeEquivalent)
      assert(!state.result.events.some((event) => ['equivalence-start', 'equivalence-passed', 'desktop-progress'].includes(event.stage)), 'Smoke test must not run or unlock full benchmarks')
      assert.equal(state.result.events.find((event) => event.stage === 'complete').detail.equivalent, false)
      console.log(browser, 'PASS')
      return
    }
    throw new Error('Smoke test timed out after five minutes')
  } finally {
    if (context) await send('browsingContext.close', { context }).catch(() => {})
    socket.close()
    for (const request of pending.values()) clearTimeout(request.timer)
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
