/* Complete observations and transactional QC remain in this dedicated Worker. */
const INDEX = 'https://cdn.jsdelivr.net/pyodide/v0.29.3/full/'
const assets = new URL('../pyodide-qc/', self.location.href)
let pyodide, controller, qualityResponse, referenceContext, supportsVersions
let queue = Promise.resolve()
const pause = () => new Promise(resolve => setTimeout(resolve, 0))
const run = async code => JSON.parse(await pyodide.runPythonAsync(code))
const post = (id, type, result) => self.postMessage({ id, type, result })
const errorMessage = error => String(error?.message || error).trim().split('\n').at(-1).replace(/^(ValueError|TypeError|OverflowError|InvalidOperation):\s*/, '')
const checkpoint = () => { if (controller?.signal.aborted) throw new Error('Operation cancelled') }
async function call(method, payload = {}) {
  pyodide.globals.set('request_json', JSON.stringify(payload))
  try { return await run(`json.dumps(workspace.${method}(**json.loads(request_json)), allow_nan=False)`) }
  finally { pyodide.globals.delete('request_json') }
}
async function classify(id, values, staged = false) {
  if (!values.length) return
  const response = new Promise(resolve => { qualityResponse = resolve })
  if (staged === 'reference') self.postMessage({id, type:'quality-values', result:values, qualityContext:referenceContext})
  else post(id, 'quality-values', values)
  const classifications = await response
  qualityResponse = null
  checkpoint()
  if (!Array.isArray(classifications)) throw new Error(classifications?.error || 'Quality classification failed')
  await call('classify_quality', { classifications, staged })
}
async function initialize(id) {
  if (pyodide) return
  post(id, 'progress', { stage: 'runtime' })
  importScripts(`${INDEX}pyodide.js`)
  pyodide = await loadPyodide({ indexURL: INDEX })
  await pyodide.loadPackage(['micropip', 'numpy', 'pandas', 'scipy', 'matplotlib', 'scikit-learn', 'pyarrow', 'pydantic'])
  const manifest = await (await fetch(new URL('manifest.json', assets))).json()
  const paths = []
  for (const wheel of manifest.wheels) {
    const response = await fetch(new URL(`wheels/${wheel.filename}`, assets))
    if (!response.ok) throw new Error(`Wheel download failed: ${wheel.filename}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('')
    if (hash !== wheel.sha256) throw new Error('Wheel integrity check failed')
    pyodide.FS.writeFile(`/tmp/${wheel.filename}`, bytes)
    paths.push(`emfs:/tmp/${wheel.filename}`)
  }
  pyodide.globals.set('wheel_json', JSON.stringify(paths))
  await pyodide.runPythonAsync(`
import os, json
os.environ['MPLBACKEND'] = 'Agg'
import micropip
await micropip.install(json.loads(wheel_json))
from saqc import SaQC
`)
  pyodide.globals.delete('wheel_json')
  for (const name of ['engine.py', 'historical.py', 'workspace.py', 'references.py', 'local_checks.py', 'local_qc.py', 'corrections.py', 'review.py', 'commit_plan.py', 'persistence.py', 'navigation.py', 'provenance.py']) {
    const url = ['engine.py', 'historical.py'].includes(name) ? new URL(name, assets) : new URL(name, self.location.href)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Module unavailable: ${name}`)
    pyodide.FS.writeFile(`/home/pyodide/${name}`, await response.text())
  }
  await pyodide.runPythonAsync('from workspace import Workspace; workspace = Workspace()')
}
async function observationPage(api, selection) {
  if(selection.versions==='auto' && supportsVersions===false)selection.versions=false
  const response = await fetch(api, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(selection), signal:controller.signal,
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => ({}))
    throw new Error(failure.error || `Page request failed: HTTP ${response.status}`)
  }
  if(response.headers?.get?.('X-Local-QC-Version-Metadata')==='unavailable')supportsVersions=false
  return response.text()
}
async function loadReference(id, payload) {
  controller = new AbortController()
  if (!pyodide) throw new Error('Open the primary workspace first')
  const interval = await call('begin_reference', {slot:payload.slot, descriptor:payload.descriptor})
  referenceContext = payload.qualityContext
  let next = null
  const visited = new Set()
  do {
    checkpoint()
    let pageText = await observationPage(payload.api, {...payload.selection,...interval,scope:'window',next})
    pyodide.globals.set('reference_page_text',pageText)
    pageText = null
    let batch
    try { batch = await run('json.dumps(workspace.reference_append(reference_page_text))') }
    finally { pyodide.globals.delete('reference_page_text') }
    await classify(id,batch.qualityValues,'reference')
    next = batch.next
    if (next) {
      if (visited.has(next)) throw new Error('Repeated SensorThings pagination link')
      visited.add(next)
    }
    post(id,'reference-progress',{slot:payload.slot,count:batch.count})
    await pause(); checkpoint()
  } while(next)
  post(id,'reference-loaded',await call('finish_reference'))
}
async function load(id, payload) {
  supportsVersions=undefined
  controller = new AbortController()
  await initialize(id)
  checkpoint()
  await call('release')
  await call('configure', { options: { missingValues: payload.missingValues || [], ...payload.configuration } })
  let remaining = payload.historySize || 0
  for (const scope of remaining ? ['history', 'window'] : ['window']) {
    let next = null
    const visited = new Set()
    do {
      checkpoint()
      let text = await observationPage(payload.api, { ...payload.selection, scope, next, ...(scope === 'history' ? { remaining } : {}) })
      pyodide.globals.set('page_text', text)
      text = null
      pyodide.globals.set('append_json', JSON.stringify({ scope, limit: scope === 'history' ? remaining : null }))
      let batch
      try { batch = await run('json.dumps(workspace.append(page_text, **json.loads(append_json)))') }
      finally { pyodide.globals.delete('page_text'); pyodide.globals.delete('append_json') }
      await classify(id, batch.qualityValues)
      if (scope === 'history') remaining -= batch.appended
      next = scope === 'history' && remaining <= 0 ? null : batch.next
      if (next) {
        if (visited.has(next)) throw new Error('Repeated SensorThings pagination link')
        visited.add(next)
      }
      post(id, 'progress', { stage: scope, count: batch.count })
      await pause()
      checkpoint()
    } while (next)
  }
  post(id, 'loaded', await call('finalize'))
}
async function qc(id, payload) {
  controller = new AbortController()
  let progress = await call('begin_qc', payload)
  while (!progress.done) {
    post(id, 'qc-progress', progress)
    await pause()
    checkpoint()
    progress = await call('qc_step')
  }
  post(id, 'qc-progress', progress)
  await pause()
  checkpoint()
  await classify(id, await call('qc_quality_values'), true)
  await pause()
  checkpoint()
  post(id, 'qc-complete', await call('commit_qc'))
}
async function prepareCommit(id) {
  controller = new AbortController()
  let progress=await call('begin_commit_plan')
  while(!progress.done) {
    await pause();checkpoint()
    progress=await call('commit_plan_step')
    post(id,'commit-progress',progress)
  }
  await pause();checkpoint()
  post(id,'commit-prepared',await call('finish_commit_plan'))
}
async function exportWorkbook(id,payload) {
  controller=new AbortController()
  if(!self.XLSX) importScripts(new URL('../../api/qc/local/xlsx-library',self.location.href).href)
  const XLSX=self.XLSX
  if(!XLSX)throw new Error('Excel library unavailable')
  const metadata=await call('export_metadata',{mode:payload.mode})
  let book=XLSX.utils.book_new(), sheet=XLSX.utils.aoa_to_sheet([['time','result','resultQuality','commitMessage','observationId','resultJSON','resultQualityJSON']])
  let cursor=0, exported=0
  try {
    while(true) {
      await pause();checkpoint()
      const page=await call('export_page',{mode:payload.mode,cursor,limit:1000})
      for(const row of page.rows)if(row.some(cell => typeof cell==='string' && cell.length>32767))throw new Error('Excel cell exceeds 32767 characters; export cannot preserve it losslessly')
      XLSX.utils.sheet_add_aoa(sheet,page.rows,{origin:-1});exported+=page.rows.length
      cursor=page.cursor
      post(id,'export-progress',{processed:page.processed,total:page.total,stage:'rows'})
      if(page.done)break
    }
    sheet['!cols']=[{wch:34},{wch:24},{wch:18},{wch:65},{wch:28},{wch:28},{wch:24}]
    sheet['!autofilter']={ref:`A1:G${exported+1}`}
    XLSX.utils.book_append_sheet(book,sheet,metadata.sheetName)
    const summary=metadata.summary
    const rows=[['Review & Commit — working draft export'],['Source',summary.primary.sourceId],['Datastream',summary.primary.id],['Name',summary.primary.name],['Temporal extent',...(summary.interval||[])],['Total observations',summary.counts.total],['Observations exported',exported],['Observations to upload',summary.counts.upload],['Pending QC',summary.counts.pending],['Invalid messages',summary.counts.invalidMessages],[],['Commit message','Observations']]
    const summarySheet=XLSX.utils.aoa_to_sheet(rows)
    let offset=0
    while(offset<summary.counts.groups) {
      const page=await call('commit_groups',{offset,limit:200})
      XLSX.utils.sheet_add_aoa(summarySheet,page.rows.map(group => [group.message,group.count]),{origin:-1})
      offset+=page.rows.length;await pause();checkpoint()
    }
    XLSX.utils.book_append_sheet(book,summarySheet,'Commit summary')
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
      ['Lossless working draft export; exporting does not write to the database.'],
      ['The first three columns match the existing time/result/resultQuality observation worksheet.'],
      ['Numerical results and IDs are text to retain full precision; safe two-bit quality masks are numeric cells.'],
      ['resultJSON/resultQualityJSON retain exact JSON tokens, including strings, null and absent fields.'],
      ['The current xlsx2istsos importer reads every sheet: extract the primary worksheet before import.'],
      ['The legacy importer rejects empty results, duplicate timestamps, temporal intervals and irregular sampling.'],
      ['It does not consume observation IDs or per-observation messages for PATCH updates.'],
      ['Use Review & Commit for versioned updates. Commit summary and notes are not import sheets.'],
    ]),'Exact data notes')
    await pause();checkpoint()
    post(id,'export-progress',{processed:exported,total:exported,stage:'packaging'})
    await pause();checkpoint()
    let bytes=XLSX.write(book,{bookType:'xlsx',type:'array',compression:true})
    book=null;sheet=null
    await pause();checkpoint()
    self.postMessage({id,type:'export-complete',result:{filename:metadata.filename,bytes}},[bytes])
    bytes=null
  } finally {book=null;sheet=null}
}
async function handle(data) {
  const { id, type, payload = {} } = data
  try {
    if(pyodide && ['load','qc','release','apply_correction','correction_preview','reset_workspace','edit_operation_message','reference_load','remove_reference'].includes(type)) {
      try {await call('ensure_editable')}catch(error){post(id,'operation-error',{operation:type,message:errorMessage(error)});return}
    }
    if(type === 'upload_command')post(id,type,await call(type,payload))
    else if (type === 'prepare_commit') await prepareCommit(id)
    else if(type === 'export') await exportWorkbook(id,payload)
    else if(['commit_groups','commit_observations','commit_operations','edit_operation_message','bulk_page'].includes(type)) post(id,type,await call(type,payload))
    else if (type === 'load') await load(id, payload)
    else if (type === 'qc') await qc(id, payload)
    else if (type === 'reference_load') await loadReference(id,payload)
    else if (type === 'remove_reference') post(id,type,await call(type,payload))
    else if (type === 'apply_correction') {
      controller = new AbortController()
      await classify(id, await call('correction_quality_values'), 'correction')
      await pause()
      checkpoint()
      post(id, type, await call(type, payload))
    }
    else if (type === 'correction_preview') {
      controller = new AbortController()
      const preview = await call(type, payload)
      await pause()
      checkpoint()
      post(id, type, preview)
    }
    else if (type === 'drift_definition') {
      const { key, parameters } = payload
      post(id, type, { key, ...await call(type, { parameters }) })
    }
    else if (['navigate', 'inspection_context', 'discard_correction', 'reset_workspace', 'focus_observation'].includes(type)) post(id, type, await call(type, payload))
    else if (['series', 'page', 'select', 'filter', 'overview', 'operation_message', 'persistence_page'].includes(type)) post(id, type, await call(type, payload))
    else if (type === 'release') post(id, 'released', pyodide ? await call('release') : {})
    else throw new Error('Unknown Worker operation')
  } catch (error) {
    if(type === 'prepare_commit' || type === 'export') {
      if(type === 'prepare_commit')await call('abort_commit_plan').catch(() => {})
      post(id,controller?.signal.aborted ? 'commit-cancelled':'commit-error',errorMessage(error))
    } else if (type === 'reference_load') {
      await call('abort_reference').catch(() => {})
      post(id,controller?.signal.aborted ? 'reference-cancelled':'reference-error',errorMessage(error))
    } else if (type === 'qc') {
      await call('abort_qc').catch(() => {})
      post(id, controller?.signal.aborted ? 'qc-cancelled' : 'qc-error', errorMessage(error))
    } else if (type === 'drift_definition') {
      post(id, type, { key: payload.key, error: errorMessage(error) })
    } else if (['apply_correction', 'correction_preview', 'reset_workspace', 'navigate', 'inspection_context', 'focus_observation', 'select', 'filter', 'operation_message', 'persistence_page', 'remove_reference','commit_groups','commit_observations','commit_operations','edit_operation_message','bulk_page','upload_command'].includes(type)) {
      if (['correction_preview','apply_correction'].includes(type)) await call('discard_correction').catch(() => {})
      post(id, 'operation-error', {operation:type,message:errorMessage(error)})
    } else {
      if (type === 'load' && pyodide) await call('release').catch(() => {})
      post(id, 'error', String(error?.message || error))
    }
  } finally { controller = null; qualityResponse = null; referenceContext = null }
}
self.onmessage = ({ data }) => {
  if (data.type === 'ping') { post(data.id, 'pong', true); return }
  if (data.type === 'quality-decoded') { qualityResponse?.(data.payload); return }
  if (data.type === 'cancel') { controller?.abort(); qualityResponse?.([]); return }
  queue = queue.then(() => handle(data))
}
