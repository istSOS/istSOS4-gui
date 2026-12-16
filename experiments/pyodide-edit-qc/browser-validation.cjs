// Node 22+, isolated Chrome started with --remote-debugging-port=9231.
// Tests transport/workspace/UI only; never executes synthetic SaQC benchmarks.
const fs = require('node:fs')
const assert = require('node:assert/strict')
async function main() {
  const tab = await (await fetch('http://127.0.0.1:9231/json/new?about:blank', {method:'PUT'})).json()
  const socket = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let id = 0
  const pending = new Map()
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (!pending.has(message.id)) return
    const request = pending.get(message.id); pending.delete(message.id)
    if (message.error) request.reject(Error(JSON.stringify(message.error)))
    else request.resolve(message.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  const wait = async (expression, timeout = 300000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const result = await evaluate(expression)
      if (result) return result
      await new Promise(resolve => setTimeout(resolve, 500))
    }
    throw Error(`Timed out: ${expression}; state=${JSON.stringify(await evaluate('window.validation'))}`)
  }
  try {
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:1100,deviceScaleFactor:1,mobile:false})
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `
window.validation = {events: [], errors: [], maxTimerDelayMs: 0, sent: {}};
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
 constructor(...args) { super(...args); window.pilotWorker = this;
  this.addEventListener('message', ({data}) => {
   const {id,type,result} = data;
   let summary = result;
   if (type === 'progress') { window.validation.progress = result; return; }
   if (type === 'series') summary = {executionMs: result.executionMs, points: result.points.length, exact: result.exact, visibleCount: result.visibleCount, hasGap: result.points.some(p=>p[1]===null), min: Math.min(...result.points.filter(p=>p[1]!==null).map(p=>p[1])), max: Math.max(...result.points.filter(p=>p[1]!==null).map(p=>p[1])), qualityPresent: result.quality.reduce((sum,p)=>sum+p[1],0)};
   if (type === 'page') summary = {executionMs:result.executionMs, offset:result.offset, total:result.total, rows:result.rows.length, first:result.rows[0]};
   window.validation.events.push({id,type,result:summary, roundTripMs: performance.now()-(window.validation.sent[id]||performance.now()), at:performance.now()});
  });
 }
 postMessage(message,...args) { window.validation.sent[message.id]=performance.now(); super.postMessage(message,...args); }
};
let previous = performance.now();
setInterval(()=>{ const now=performance.now(); window.validation.maxTimerDelayMs=Math.max(window.validation.maxTimerDelayMs,now-previous-50); previous=now; },50);
window.addEventListener('error',event=>window.validation.errors.push(event.message));
` })
    const origin = process.argv[2] || 'http://127.0.0.1:3011'
    const change = async (selector, value) => {
      await evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    }
    await send('Page.navigate', { url: `${origin}/qc` })
    await wait(`document.querySelector('[aria-label="Edit & QC (Local) — Experimental"]')`)
    // A local mock token exercises source authentication plumbing, never a real credential.
    await evaluate(`(()=>{const token='mock.'+btoa(JSON.stringify({sub:'mock-editor',role:'editor',exp:Math.floor(Date.now()/1000)+3600}))+'.mock'; localStorage.setItem('data-source-tokens',JSON.stringify({'http://127.0.0.1:8766/v1.1':{token,expiresAt:null}}));})()`)
    await send('Page.reload')
    await wait(`document.querySelector('main select:nth-of-type(1)') || document.querySelector('main select')`)
    await wait(`Array.from(document.querySelectorAll('main select')).some(s=>Array.from(s.options).some(o=>o.value==='1'))`)
    // Source and Datastream selects occupy separate labels.
    await evaluate(`(()=>{const select=Array.from(document.querySelectorAll('main select')).find(s=>Array.from(s.options).some(o=>o.textContent.includes('Mock annual')));Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'1');select.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    await wait(`!Array.from(document.querySelectorAll('footer button')).find(b=>b.textContent.includes('Edit & QC (Local)'))?.disabled`)
    await evaluate(`(()=>{const select=document.querySelectorAll('main select')[2];Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'330');select.dispatchEvent(new Event('change',{bubbles:true}));})()`)
    await change('main input[type="datetime-local"]', '2025-01-01T05:30:00.000')
    await evaluate(`(()=>{const inputs=document.querySelectorAll('main input[type="datetime-local"]');const input=inputs[1];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2026-01-01T05:29:00.000');input.dispatchEvent(new Event('input',{bubbles:true}));})()`)
    await evaluate(`Array.from(document.querySelectorAll('footer button')).find(b=>b.textContent.includes('Edit & QC (Local)')).click()`)
    await wait(`location.pathname.endsWith('/qc/local') && Array.from(document.querySelectorAll('main select'))[1]?.value==='0'`)
    const entry = await evaluate(`Object.fromEntries(new URLSearchParams(location.search))`)
    assert.equal(entry.sourceId,'source-1')
    assert.equal(entry.datastreamId,'1')
    assert.equal(entry.utcOffset,'330')
    assert.equal(Date.parse(entry.start+'Z'),Date.parse('2025-01-01T00:00:00Z'))
    assert.equal(Date.parse(entry.end+'Z'),Date.parse('2025-12-31T23:59:00Z'))
    // Small dataset through the integrated UI, then dispose before annual load.
    await evaluate(`(()=>{const input=document.querySelectorAll('main input[type="datetime-local"]')[1];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2025-01-01T06:30');input.dispatchEvent(new Event('input',{bubbles:true}));})()`)
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Load observations').click()`)
    const small = await wait(`window.validation.events.find(e=>e.type==='loaded') || window.validation.events.find(e=>e.type==='error')`)
    assert.equal(small.type,'loaded',JSON.stringify(small))
    assert.equal(small.result.count,61)
    await wait(`window.validation.events.some(e=>e.type==='page')`)
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel / close workspace').click()`)
    await wait(`window.validation.events.some(e=>e.type==='released')`)
    await wait(`!Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Load observations').disabled`)
    await evaluate(`(()=>{const input=document.querySelectorAll('main input[type="datetime-local"]')[1];Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2026-01-01T05:29');input.dispatchEvent(new Event('input',{bubbles:true}));window.validation.events=[];window.validation.maxTimerDelayMs=0;})()`)
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Load observations').click()`)
    const loaded = await wait(`window.validation.events.find(e=>e.type==='loaded') || (window.validation.events.some(e=>e.type==='error') ? {error:window.validation.events}:null)`)
    assert(!loaded.error, JSON.stringify(loaded.error))
    assert.equal(loaded.result.count, 525600)
    const overview = await wait(`window.validation.events.find(e=>e.type==='series')`)
    assert(overview.result.points <= 4700)
    assert(overview.result.hasGap)
    assert(overview.result.qualityPresent > 0)
    const table = await wait(`window.validation.events.find(e=>e.type==='page')`)
    assert.equal(table.result.first.id, '9007199254740993')
    await wait(`document.querySelectorAll('tbody tr').length === 100`)
    // Exercise the actual ECharts wheel -> debounce -> Worker viewport flow.
    await evaluate(`document.querySelector('[aria-label="Observation values and independent quality-presence counts over time"]').scrollIntoView({block:'center'})`)
    const rect = await evaluate(`(()=>{const r=document.querySelector('[aria-label="Observation values and independent quality-presence counts over time"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/3}})()`)
    await send('Input.dispatchMouseEvent', {type:'mouseMoved', x:rect.x, y:rect.y})
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY: -180 })
    await wait(`window.validation.events.filter(e=>e.type==='series').length > 1`, 15000)
    await evaluate(`window.pilotWorker.postMessage({id:9001,type:'series',payload:{start:${loaded.result.extent[0]},end:${loaded.result.extent[0]+3600000}}})`)
    const zoom = await wait(`window.validation.events.find(e=>e.id===9001)`)
    assert(zoom.result.exact)
    assert.equal(zoom.result.visibleCount, 61)
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Next').click()`)
    const next = await wait(`window.validation.events.find(e=>e.type==='page' && e.result.offset===100)`)
    assert.equal(next.result.rows, 100)
    const uiMetrics = await evaluate(`JSON.parse(document.querySelector('details:last-of-type pre').textContent)`)
    await evaluate(`window.validation.beforeReleaseHeap = performance.memory?.usedJSHeapSize ?? null`)
    await send('HeapProfiler.collectGarbage')
    const before = await send('Runtime.getHeapUsage')
    const processBefore = await send('Performance.getMetrics').catch(() => null)
    await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }).then(result => fs.writeFileSync('/tmp/istsos-edit-qc-pilot.png', Buffer.from(result.data,'base64')))
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel / close workspace').click()`)
    const released = await wait(`window.validation.events.find(e=>e.type==='released')`)
    assert.equal(released.result.storageBytes, 0)
    await wait(`document.querySelector('[role=status]').textContent.includes('Workspace closed')`)
    await send('HeapProfiler.collectGarbage')
    const after = await send('Runtime.getHeapUsage')
    // Start again and cancel after at least one ingested page; no late workspace may appear.
    await evaluate(`window.validation.progress=null; Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Load observations').click()`)
    await wait(`window.validation.progress?.count >= 1440`)
    await evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Cancel / close workspace').click()`)
    await new Promise(resolve => setTimeout(resolve, 500))
    assert(await evaluate(`document.querySelector('[role=status]').textContent.includes('Workspace closed')`))
    const report = { capturedAt: new Date().toISOString(), source: 'deterministic mock, NOT real data', browser: await send('Browser.getVersion'),
      entry, smallDataset: small, loaded, overview, uiMetrics, exactZoom: zoom, nextPage: next, released,
      memory: {before, after, performance: processBefore, note:'CDP main renderer heap; excludes dedicated Worker/WASM and browser RSS'},
      ...(await evaluate('window.validation')), cancellation: 'passed during paginated ingestion; session terminated and remained closed', screenshot: '/tmp/istsos-edit-qc-pilot.png' }
    fs.writeFileSync(process.argv[3] || '/tmp/istsos-edit-qc-browser.json', JSON.stringify(report,null,2)+'\n')
    console.log(JSON.stringify({count:loaded.result.count, loadMs:loaded.result.loadMs, retrievalMs:loaded.result.retrievalMs, constructionMs:loaded.result.constructionMs, overview:overview.result, zoom:zoom.roundTripMs, table:next.roundTripMs, released:released.result, maxTimerDelayMs:report.maxTimerDelayMs, errors:report.errors},null,2))
    assert.equal(report.errors.length,0)
  } finally { socket.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
