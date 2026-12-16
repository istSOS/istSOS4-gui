// Real Chrome desktop validation, one worker/runtime for the entire session.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function cdp(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    const request = pending.get(message.id)
    if (!request) return
    pending.delete(message.id)
    if (message.error) request.reject(new Error(JSON.stringify(message.error)))
    else request.resolve(message.result)
  }
  return {
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    }),
    close: () => socket.close(),
  }
}

async function main() {
  const info = await (await fetch('http://127.0.0.1:9227/json/version')).json()
  const tabs = await (await fetch('http://127.0.0.1:9227/json')).json()
  const tab = tabs.find((item) => item.type === 'page')
  assert(tab, 'No Chrome page')
  const browser = await cdp(info.webSocketDebuggerUrl)
  const page = await cdp(tab.webSocketDebuggerUrl)
  const evaluate = async (expression) => {
    const response = await page.send('Runtime.evaluate', { expression, returnByValue: true })
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails))
    return response.result.value
  }
  const output = process.argv[2] || path.join(__dirname, 'results/browser-desktop.json')
  const resumeMemory = process.argv.includes('--resume-memory')
  const report = resumeMemory ? JSON.parse(fs.readFileSync(output, 'utf8'))
    : { capturedAt: new Date().toISOString(), browser: await browser.send('Browser.getVersion'), events: [], memory: [], cancellation: [] }
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n')

  async function snapshot(checkpoint) {
    // This Chrome endpoint exposes worker targets but does not answer child
    // Runtime RPCs. Measure page V8 + actual Chrome RSS; do not invent worker heap.
    await page.send('HeapProfiler.collectGarbage')
    await delay(250)
    const pageHeap = await page.send('Runtime.getHeapUsage')
    const { processInfo } = await browser.send('SystemInfo.getProcessInfo')
    const processes = processInfo.map((process) => {
      const status = fs.readFileSync(`/proc/${process.id}/status`, 'utf8')
      const match = status.match(/^VmRSS:\s+(\d+) kB$/m)
      assert(match, `RSS unavailable for Chrome PID ${process.id}`)
      return { pid: process.id, type: process.type, rssBytes: Number(match[1]) * 1024 }
    })
    return { ...checkpoint, pageV8GcForced: true, workerV8GcForced: false, pageJsHeap: pageHeap,
      workerJsHeap: null, workerHeapLimit: 'Child Runtime.getHeapUsage did not respond in this Chrome environment', processes,
      browserProcessRssSumBytes: processes.reduce((total, process) => total + process.rssBytes, 0),
      rendererRssSumBytes: processes.filter((process) => process.type === 'renderer').reduce((total, process) => total + process.rssBytes, 0) }
  }

  async function drainUntilComplete(cancelKind = null) {
    const startIndex = report.events.length
    let cancellationSent = false
    const deadline = Date.now() + 1800_000
    while (Date.now() < deadline) {
      await delay(500)
      const state = await evaluate('({events: window.probeEvents?.splice(0) || [], done: window.probeDone, metrics: window.probeMetrics, cancelLatencyMs: window.softCancelLatencyMs})')
      for (const event of state.events) {
        report.events.push(event)
        if (event.stage === 'error') { save(); throw new Error(String(event.detail)) }
        if (event.stage === 'memory-checkpoint') {
          report.memory.push(await snapshot(event.detail))
          await evaluate('window.resumeSnapshot()')
          console.log(`Memory cycle ${event.detail.cycle} ${event.detail.phase}`)
        }
        if (event.stage === 'desktop-progress' && (event.detail.batch === 1 || event.detail.batch % 8 === 0 || event.detail.processed === event.detail.total)) {
          console.log(JSON.stringify({ ...event.detail, elapsedMs: event.elapsedMs }))
        }
        if (cancelKind && !cancellationSent && event.stage === 'desktop-progress' && event.detail.kind === cancelKind) {
          await evaluate('window.softCancel()')
          cancellationSent = true
        }
      }
      report.metrics = state.metrics
      save()
      if (!state.done) continue
      if (cancelKind) {
        const events = report.events.slice(startIndex)
        const cancelled = events.find((event) => event.stage === 'cancelled')
        const progress = events.filter((event) => event.stage === 'desktop-progress')
        assert(cancelled && cancelled.detail.datasetRetained && cancelled.detail.partialResultsDiscarded, 'Soft cancellation failed')
        assert(progress.length && progress.at(-1).detail.processed < 525600, 'Cancellation did not interrupt work')
        assert(!events.some((event) => event.stage === 'desktop-result'), 'Partial work published a complete result')
        report.cancellation.push({ kind: cancelKind, lastProgress: progress.at(-1).detail, latencyMs: state.cancelLatencyMs, ...cancelled.detail })
      }
      return report.events.slice(startIndex)
    }
    throw new Error('Desktop stage timed out after 30 minutes')
  }

  const command = async (operation, measureMemory = false) => {
    await evaluate(`window.desktopCommand(${JSON.stringify({ type: 'benchmark', size: 525600, operation, measureMemory })})`)
  }
  try {
    await page.send('Network.enable')
    await page.send('Network.setCacheDisabled', { cacheDisabled: true })
    if (resumeMemory) {
      assert.equal(report.memory.length, 0, 'Recovery is only valid at the initial memory pause')
      const checkpoint = await evaluate('JSON.parse(document.getElementById("results").textContent)')
      assert(checkpoint.stage === 'memory-checkpoint' && checkpoint.detail.cycle === 0 && checkpoint.detail.phase === 'released')
      report.measurementRecovery = 'Resumed initial pause after empty worker URL and unavailable child Runtime RPCs; measured page V8 + Chrome RSS, same worker/runtime retained.'
      report.events.push(checkpoint)
      report.memory.push(await snapshot(checkpoint.detail))
      await evaluate('window.resumeSnapshot()')
    } else {
      await page.send('Page.navigate', { url: 'http://127.0.0.1:8765/experiments/pyodide-qc/probe.html?autorun&desktop' })
      await drainUntilComplete()
      assert(report.events.some((event) => event.stage === 'equivalence-passed'))
      await command('desktop-variance')
      await drainUntilComplete()
      await command('desktop-history')
      await drainUntilComplete()
      for (const [operation, kind] of [['desktop-variance', 'variance'], ['desktop-history', 'historical']]) {
        await command(operation)
        await drainUntilComplete(kind)
        // A soft cancellation keeps the same Python runtime and source dataset usable.
        await command('check:0')
        await drainUntilComplete()
      }
      await command('desktop-lifecycle', true)
    }
    await drainUntilComplete()
    assert.equal(report.events.filter((event) => event.stage === 'runtime-ready').length, 1, 'Runtime restarted during session')
    const completed = report.events.filter((event) => event.stage === 'desktop-result')
    assert.equal(completed.length, 8, 'Expected one variance + two histories + five QC cycles')
    assert(completed.every((event) => event.detail.nativeEquivalent))
    assert.equal(report.memory.length, 16)
    assert(report.memory.filter((sample) => sample.phase === 'released').every((sample) => sample.dataframeAccountedBytes === 0 && sample.retainedQcArrayBytes === 0))
    report.passed = true
    report.finishedAt = new Date().toISOString()
    save()
    console.log('Desktop acceptance passed')
  } finally { page.close(); browser.close() }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
