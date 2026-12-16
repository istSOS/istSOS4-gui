'use client'

import { getLiveDefaultWindow } from '@/features/observations/lib/observationWindow'
import {
  type QualityMode,
  qualityConstraintsOf,
  qualityModeOf,
} from '@/features/observations/lib/resultQuality'
import Button from '@/features/qc/components/QcButton'
import type { QcGraphViewport } from '@/features/qc/components/QcGraph'
import QcTable, { PAGE_SIZE } from '@/features/qc/components/QcTable'
import { NO_DATA_VALUES } from '@/features/qc/lib/bitmask'
import { bufferSize } from '@/features/qc/lib/bitmask'
import { runnableSlots } from '@/features/qc/lib/checks'
import { QC_LIMITS } from '@/features/qc/lib/limits'
import { hasStoredConstraints } from '@/features/qc/lib/storedBitmask'
import {
  browserUtcOffset,
  formatObservationTime,
  formatUtcOffset,
  utcTimestamp,
} from '@/features/qc/lib/timezone'
import type {
  Constraint,
  Drafts,
  QcDatastream,
  QcRow,
} from '@/features/qc/lib/types'
import { useQcWorkflowNavigation } from '@/features/qc/lib/useQcWorkflowNavigation'
import { localQcPersistence } from '@/services/localQcPersistence'
import { Popover, PopoverContent, PopoverTrigger } from '@heroui/popover'
import { Spinner } from '@heroui/spinner'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'

import UtcDateRangeInputs from '@/components/date-time/UtcDateRangeInputs'

import { useAsOf } from '@/context/AsOfContext'

import {
  getAllDataSourceTokens,
  getDataSourceToken,
} from '@/lib/dataSourceTokens'

import CompactQcChecks from './CompactQcChecks'
import CorrectionNavigator, { type Navigation } from './CorrectionNavigator'
import CorrectionToolbar, {
  type CorrectionPreview,
  type DriftDefinition,
} from './CorrectionToolbar'
import styles from './LocalQcEditorPage.module.css'
import QualityOverview, { type Overview } from './QualityOverview'
import ReferenceDatastreams from './ReferenceDatastreams'
import ReviewCommit, {
  type CommitGroups,
  type CommitObservations,
  type CommitOperations,
  type CommitSummary,
} from './ReviewCommit'

import {
  COMBINED_MESSAGE_LIMIT,
  OPERATION_MESSAGE_BYTES,
  operationMessageStatus,
} from '../lib/commitMessages'
import type { LocalQcSelection } from '../lib/entry'
import {
  type UploadControl,
  type UploadStatus,
  runPersistence,
} from '../lib/persistence'
import type { ReferenceInfo, ReferenceSeries } from '../lib/references'
import {
  type ObservationFilter,
  boundedDrafts,
  chartRows,
  classifyQuality,
  exactRow,
  filterLabelKey,
  observationFilters,
  tableSelectionRange,
} from '../lib/view'

const QcGraph = dynamic(() => import('./LocalQcGraph'), {
  ssr: false,
})
const basePath = (
  process.env.NEXT_PUBLIC_BASE_PATH?.trim() ||
  (process.env.NODE_ENV === 'production' ? '/NEXT_APP_URL' : '')
).replace(/\/+$/, '')
const STEPS = ['choose', 'inspect', 'correct', 'validate', 'review'] as const
const selectionConditions = [
  'all',
  'failed',
  'partial',
  'failed_partial',
  'pass',
  'no_data',
  'modified',
  'pending',
] as const
const control =
  'rounded border border-default-300 bg-content1 px-3 py-2 text-sm disabled:opacity-50'
// Firefox can restore a stale disabled state on native buttons before hydration.
const stepButtonSessionProps = { autoComplete: 'off' }
const noAction = () => {}
type Stream = {
  id: string
  name: string
  thing: string
  unit: string
  sourceId: string
  endpoint: string
  phenomenonTime?: string
  constraints: Constraint[] | null
  mode: QualityMode
  samplingFrequency?: string
}
type Metadata = {
  count: number
  extent: [number, number] | null
  cadenceMs: number
}
type Selection = {
  key?: string | null
  count: number
  extent: [number, number] | null
  interval?: [string, string] | null
  revision?: number
  offset: number
}

type WorkspaceState = {
  activeFilter: ObservationFilter
  counts: Record<ObservationFilter, number>
  filteredCount: number
  selection: Selection
  qualityCounts: Record<string, number>
  revalidation?: {
    observations: number
    checks: number
    bySlot: Record<string, number>
  }
  modifiedCount: number
  revision: number
  navigation?: Navigation | null
}

export default function LocalQcEditorPage({
  initialSelection: initial,
}: {
  initialSelection: LocalQcSelection
}) {
  const [initialSelection] = useState(initial)
  const { t } = useTranslation()
  const router = useRouter()
  const { isSnapshot, clearSnapshot } = useAsOf()
  const worker = useRef<Worker | null>(null)
  const uploadRpc = useRef(
    new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >()
  )
  const uploadControl = useRef<UploadControl>({ stop: false })
  const uploadActive = useRef(false)
  const [uploadStatus, setUploadStatus] = useState<UploadStatus | null>(null)
  const session = useRef(0)
  const metadataRequest = useRef<AbortController | null>(null)
  const busyRef = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sequence = useRef(0)
  const latest = useRef<Record<string, number>>({})
  const viewportRange = useRef<{ start?: number; end?: number }>({})
  const chartSelectionAnchor = useRef<string | null>(null)
  const tableSelectionAnchor = useRef<string | null>(null)
  const [streams, setStreams] = useState<Stream[]>([])
  const [sources, setSources] = useState<{ id: string; name: string }[]>([])
  const [sourceId, setSourceId] = useState(initialSelection.sourceId)
  const editableStreams = useMemo(
    () =>
      streams.flatMap((item, index) =>
        item.sourceId === sourceId && hasStoredConstraints(item)
          ? [{ item, index }]
          : []
      ),
    [streams, sourceId]
  )
  const [selectedStream, setSelectedStream] = useState('')
  const [start, setStart] = useState(initialSelection.start)
  const [end, setEnd] = useState(initialSelection.end)
  const [utcOffset, setUtcOffset] = useState(initialSelection.utcOffset ?? 0)
  useEffect(() => {
    if (initialSelection.utcOffset !== null) return
    let mounted = true
    Promise.resolve().then(() => {
      if (mounted) setUtcOffset(browserUtcOffset())
    })
    return () => {
      mounted = false
    }
  }, [initialSelection])
  const [busy, setBusy] = useState(false)
  const [qcScope, setQcScope] = useState<
    'all' | 'selected' | 'affected' | null
  >(null)
  const [qcMessage, setQcMessage] = useState('')
  const [qcMessageLoading, setQcMessageLoading] = useState(false)
  const qcDialog = useRef<HTMLDialogElement>(null)
  const [runningScope, setRunningScope] = useState<
    'all' | 'selected' | 'affected' | null
  >(null)
  const [references, setReferences] = useState<ReferenceInfo[]>([])
  const [plotReferences, setPlotReferences] = useState<ReferenceSeries[]>([])
  const [referenceVisible, setReferenceVisible] = useState<
    Record<string, boolean>
  >({})
  const [referenceLoading, setReferenceLoading] = useState(false)
  const referenceStarted = useRef(false)
  const changeReferenceVisibility = useCallback(
    (slot: string, visible: boolean) =>
      setReferenceVisible((previous) => ({ ...previous, [slot]: visible })),
    []
  )
  const visibleReferenceSeries = useMemo(
    () =>
      plotReferences.map((ref) => ({
        ...ref,
        visible: referenceVisible[ref.slot] !== false,
      })),
    [plotReferences, referenceVisible]
  )
  const [slots, setSlots] = useState<number[]>([])
  const [qualityScope, setQualityScope] = useState<'all' | 'visible'>('all')
  const qualityScopeRef = useRef<'all' | 'visible'>('all')
  const [overview, setOverview] = useState<Overview>({
    total: 0,
    counts: {},
    changed: 0,
  })
  const [intervalOpen, setIntervalOpen] = useState(false)
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState | null>(
    null
  )
  const [plotDrafts, setPlotDrafts] = useState<Drafts>({})
  const [tableDrafts, setTableDrafts] = useState<Drafts>({})
  const [selectionStart, setSelectionStart] = useState(initialSelection.start)
  const [selectionEnd, setSelectionEnd] = useState(initialSelection.end)
  const [discovering, setDiscovering] = useState(true)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [metadata, setMetadata] = useState<Metadata | null>(null)
  const [loadedRange, setLoadedRange] = useState<{
    start: string
    end: string
  } | null>(null)
  const [rows, setRows] = useState<QcRow[]>([])
  const [plotRows, setPlotRows] = useState<QcRow[]>([])
  const [tableSelected, setTableSelected] = useState<string[]>([])
  const [tableFocusKey, setTableFocusKey] = useState<string | null>(null)
  const [plotSelected, setPlotSelected] = useState<string[]>([])
  const [selection, setSelection] = useState<Selection>({
    count: 0,
    extent: null,
    offset: 0,
  })
  const [originalQualityBuckets, setOriginalQualityBuckets] = useState<
    QcGraphViewport['qualityBuckets']
  >([])
  const [reviewBuckets, setReviewBuckets] = useState<
    [number, number, Record<string, number>][]
  >([])
  const [qualityBuckets, setQualityBuckets] = useState<
    QcGraphViewport['qualityBuckets']
  >([])
  const [page, setPage] = useState(0)
  const pageRef = useRef(0)
  const [brushSelection, setBrushSelection] = useState(false)
  const [commitSummary, setCommitSummary] = useState<CommitSummary | null>(null)
  const [commitGroups, setCommitGroups] = useState<CommitGroups | null>(null)
  const [commitOperations, setCommitOperations] =
    useState<CommitOperations | null>(null)
  const [commitObservations, setCommitObservations] =
    useState<CommitObservations | null>(null)
  const [step, setStep] = useState(1)
  const { mainRef, footerRef } = useQcWorkflowNavigation(step)
  const stepRef = useRef(1)
  const [navigation, setNavigation] = useState<Navigation | null>(null)
  const navigationRef = useRef<Navigation | null>(null)
  const [viewCommand, setViewCommand] = useState<{
    range: [number, number]
    version: number
  } | null>(null)
  const [correctionPreview, setCorrectionPreview] =
    useState<CorrectionPreview | null>(null)
  const [driftDefinition, setDriftDefinition] =
    useState<DriftDefinition | null>(null)
  const [plotPreviewTokens, setPlotPreviewTokens] = useState<
    Record<string, string>
  >({})
  const [plotPreview, setPlotPreview] = useState<Record<string, number | null>>(
    {}
  )
  const [plotPreviewRuns, setPlotPreviewRuns] =
    useState<Record<string, number>>()
  const [showTable, setShowTable] = useState(true)
  const stream = streams[Number(selectedStream)]
  const encoded =
    stream?.mode === 'bitmask' &&
    stream.constraints !== null &&
    stream.constraints.length <= 4
  const locked = busy || discovering
  const rangeChanged =
    !!metadata &&
    !!loadedRange &&
    (utcTimestamp(start) !== utcTimestamp(loadedRange.start) ||
      utcTimestamp(end) !== utcTimestamp(loadedRange.end))

  const request = useCallback((type: string, payload = {}) => {
    const id = ++sequence.current
    latest.current[type] = id
    worker.current?.postMessage({ id, type, payload })
  }, [])

  const drafts = useMemo(
    () => ({ ...plotDrafts, ...tableDrafts }),
    [plotDrafts, tableDrafts]
  )
  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  function close() {
    session.current++
    metadataRequest.current?.abort()
    metadataRequest.current = null
    busyRef.current = false
    setRunningScope(null)
    setReviewBuckets([])
    setReferences([])
    setPlotReferences([])
    setReferenceVisible({})
    setReferenceLoading(false)
    referenceStarted.current = false
    setWorkspaceState(null)
    setSlots([])
    setPlotDrafts({})
    setTableDrafts({})
    setOriginalQualityBuckets([])
    if (timer.current) clearTimeout(timer.current)
    worker.current?.terminate()
    worker.current = null
    for (const rpc of uploadRpc.current.values())
      rpc.reject(new Error('Workspace closed'))
    uploadRpc.current.clear()
    setUploadStatus(null)
    latest.current = {}
    viewportRange.current = {}
    chartSelectionAnchor.current = null
    tableSelectionAnchor.current = null
    setBusy(false)
    setQcScope(null)
    setQcMessage('')
    setQcMessageLoading(false)
    setNavigation(null)
    navigationRef.current = null
    setViewCommand(null)
    setCorrectionPreview(null)
    setDriftDefinition(null)
    setPlotPreview({})
    setPlotPreviewTokens({})
    setMetadata(null)
    setQualityScope('all')
    qualityScopeRef.current = 'all'
    setOverview({ total: 0, counts: {}, changed: 0 })
    setIntervalOpen(false)
    setLoadedRange(null)
    setRows([])
    setPlotRows([])
    setTableSelected([])
    setTableFocusKey(null)
    setPlotSelected([])
    setQualityBuckets([])
    setSelection({ count: 0, extent: null, offset: 0 })
    setCommitSummary(null)
    setCommitGroups(null)
    setCommitOperations(null)
    setCommitObservations(null)
    setStep(1)
    setStatus('')
    setError('')
    setWarning('')
  }

  useEffect(() => {
    const abort = new AbortController()
    const pendingUploads = uploadRpc.current
    fetch(`${basePath}/api/data-sources/things`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profile: 'qc-local',
        tokens: getAllDataSourceTokens(),
      }),
      signal: abort.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.json()
        const entries: Stream[] = data.things.flatMap(
          (thing: { name?: string; Datastreams?: Record<string, unknown>[] }) =>
            (thing.Datastreams ?? []).map((ds) => ({
              id: String(ds['@iot.id'] ?? ds.id),
              name: String(ds.name),
              thing: thing.name ?? '',
              unit: String(
                (ds.unitOfMeasurement as { symbol?: string })?.symbol ?? ''
              ),
              sourceId: String(ds.__sourceId),
              endpoint: String(ds.__sourceEndpoint),
              phenomenonTime:
                typeof ds.phenomenonTime === 'string'
                  ? ds.phenomenonTime
                  : undefined,
              constraints: qualityConstraintsOf(ds),
              mode: qualityModeOf(ds),
            }))
        )
        setStreams(entries)
        setSources(data.sources)
        const source =
          data.sources.find(
            (source: { id: string }) => source.id === initialSelection.sourceId
          ) ?? data.sources[0]
        setSourceId(source?.id ?? '')
        const index = entries.findIndex(
          (item) =>
            item.sourceId === source?.id &&
            item.id === initialSelection.datastreamId &&
            hasStoredConstraints(item)
        )
        if (index >= 0) {
          setSelectedStream(String(index))
          if (!initialSelection.start || !initialSelection.end) {
            const range = getLiveDefaultWindow(entries[index].phenomenonTime)
            setStart(range.startIso)
            setEnd(range.endIso)
          }
        }
        setError(
          data.sources
            .filter((source: { error?: string }) => source.error)
            .map(
              (source: { name: string; error: string }) =>
                `${source.name}: ${source.error}`
            )
            .join('; ')
        )
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(String(error))
      })
      .finally(() => {
        if (!abort.signal.aborted) setDiscovering(false)
      })
    return () => {
      abort.abort()
      metadataRequest.current?.abort()
      worker.current?.terminate()
      for (const rpc of pendingUploads.values())
        rpc.reject(new Error('Workspace closed'))
      pendingUploads.clear()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [initialSelection])

  const invalidateViews = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    latest.current.series = -1
    latest.current.page = -1
  }, [])

  const changeViewport = useCallback(
    (start: number, end: number) => {
      latest.current.series = -1
      latest.current.overview = -1
      viewportRange.current = { start, end }
      if (busyRef.current) return
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        request('series', { start, end })
        if (stepRef.current >= 3)
          request('page', { offset: 0, limit: PAGE_SIZE, focus: true })
      }, 120)
    },
    [request]
  )
  const selectRange = useCallback(
    (start: number, end: number, mode?: 'add' | 'remove') => {
      if (busyRef.current) return
      invalidateViews()
      setBrushSelection(!mode)
      request(
        'select',
        stepRef.current === 3
          ? { start, end, interval_mode: mode ?? 'replace' }
          : { start, end, focus: true }
      )
    },
    [invalidateViews, request]
  )
  const viewport = useMemo<QcGraphViewport | undefined>(
    () =>
      metadata?.extent
        ? {
            extent: metadata.extent,
            qualityBuckets,
            originalQualityBuckets,
            // Selection updates markers without asking the shared chart to refocus.
            selectionVersion: 0,
            selectionCount: selection.count,
            brushSelection,
            selectionExtent: selection.extent,
            cadenceMs: metadata.cadenceMs || 60000,
            onChange: changeViewport,
            onRangeSelect: selectRange,
          }
        : undefined,
    [
      metadata,
      qualityBuckets,
      originalQualityBuckets,
      selection.extent,
      selection.count,
      brushSelection,
      changeViewport,
      selectRange,
    ]
  )
  useEffect(() => {
    qualityScopeRef.current = qualityScope
    if (metadata)
      request(
        'overview',
        qualityScope === 'visible' ? viewportRange.current : {}
      )
  }, [qualityScope, metadata, request])

  useEffect(() => {
    stepRef.current = step
    if (!metadata) return
    if (step === 5) return
    request('inspection_context', { enabled: step === 3 })
    if (step >= 3 && !navigationRef.current) {
      busyRef.current = true
      setBusy(true)
      request('navigate', {
        mode: 'browse',
        action: 'first',
        duration: 604800000,
        overlap: 0,
      })
    }
  }, [step, metadata, request])

  const callUpload = useCallback(
    (action: string, payload: Record<string, unknown> = {}) =>
      new Promise<unknown>((resolve, reject) => {
        if (!worker.current) {
          reject(new Error('Workspace is closed'))
          return
        }
        const id = ++sequence.current
        uploadRpc.current.set(id, { resolve, reject })
        worker.current.postMessage({
          id,
          type: 'upload_command',
          payload: { action, ...payload },
        })
      }),
    []
  )

  async function persist(
    mode: 'start' | 'resume' | 'retry' | 'reconcile',
    options?: { allow_pending: boolean; acknowledge_race: boolean }
  ) {
    if (busyRef.current || !stream || isSnapshot) return
    busyRef.current = true
    setBusy(true)
    setError('')
    uploadControl.current = { stop: false }
    uploadActive.current = true
    try {
      await runPersistence({
        mode,
        options,
        rpc: callUpload,
        control: uploadControl.current,
        onStatus: (state) =>
          setUploadStatus({
            ...state,
            stopping:
              uploadControl.current.stop &&
              !['paused', 'closed', 'complete'].includes(state.phase),
          }),
        http: (payload) =>
          localQcPersistence({
            sourceId: stream.sourceId,
            datastreamId: stream.id,
            token: getDataSourceToken(stream.endpoint),
            ...payload,
          } as Parameters<typeof localQcPersistence>[0]),
      })
    } catch (error) {
      setError(String(error))
    } finally {
      uploadActive.current = false
      request('prepare_commit')
    }
  }
  function stopUpload() {
    uploadControl.current.stop = true
    setUploadStatus((previous) =>
      previous ? { ...previous, stopping: true } : previous
    )
  }
  async function finishUpload() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      setUploadStatus((await callUpload('finish')) as UploadStatus)
    } catch (error) {
      setError(String(error))
    } finally {
      request('prepare_commit')
    }
  }
  useEffect(() => {
    if (!uploadStatus?.locked) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [uploadStatus?.locked])

  function goToStep(next: number) {
    if (busyRef.current || uploadStatus?.locked) return
    if (next === 5) {
      invalidateViews()
      busyRef.current = true
      setBusy(true)
      setError('')
      setCommitSummary(null)
      setCommitGroups(null)
      setCommitOperations(null)
      setCommitObservations(null)
      request('prepare_commit')
    }
    setStep(next)
  }

  function updateWorkspace(state: WorkspaceState) {
    setWorkspaceState(state)
    if (state.navigation && navigationRef.current) {
      setNavigation(state.navigation)
      navigationRef.current = state.navigation
    }
  }

  function performOperation(
    type: string,
    payload: Record<string, unknown> = {}
  ) {
    if (busyRef.current) return
    if (
      ['commit_groups', 'commit_observations', 'commit_operations'].includes(
        type
      )
    ) {
      request(type, payload)
      return
    }
    invalidateViews()
    setError('')
    setStatus(t('qc.local.preparing_correction'))
    setBusy(true)
    busyRef.current = true
    request(type, payload)
  }

  function selectCategory(category: string) {
    if (busy) return
    invalidateViews()
    setBrushSelection(false)
    request('select', {
      category,
      ...(qualityScopeRef.current === 'visible' ? viewportRange.current : {}),
    })
  }

  function selectTableObservation(
    key: string,
    mode: 'replace' | 'range' | 'toggle',
    focus?: boolean
  ) {
    if (busyRef.current) return
    const anchor = tableSelectionAnchor.current
    tableSelectionAnchor.current = key
    invalidateViews()
    setBrushSelection(false)
    if (mode === 'range') {
      request('select', { add: tableSelectionRange(rows, anchor, key) })
    } else if (mode === 'toggle') {
      request('select', { toggle: [key] })
    } else {
      request('select', { keys: [key] })
      if (focus)
        performOperation('focus_observation', {
          key,
          duration: navigation?.range
            ? navigation.range[1] - navigation.range[0]
            : 604800000,
        })
    }
  }

  function refreshViews(state?: WorkspaceState) {
    if (state)
      pageRef.current = Math.min(
        pageRef.current,
        Math.max(0, Math.ceil(state.filteredCount / PAGE_SIZE) - 1)
      )
    request('series', viewportRange.current)
    request('page', { offset: pageRef.current * PAGE_SIZE, limit: PAGE_SIZE })
  }
  useEffect(() => {
    if (qcScope && !qcDialog.current?.open) qcDialog.current?.showModal()
    else if (!qcScope && qcDialog.current?.open) qcDialog.current.close()
  }, [qcScope])

  const qcMessageStatus = operationMessageStatus(qcMessage)

  function prepareChecks(scope: 'all' | 'selected' | 'affected') {
    if (busyRef.current || isSnapshot || !slots.length) return
    setQcScope(scope)
    setQcMessage('')
    setQcMessageLoading(true)
    request('operation_message', { operation: 'qc', slots, scope })
  }
  function closeQcDialog() {
    latest.current.operation_message = -1
    setQcScope(null)
  }

  function runChecks(
    scope: 'all' | 'selected' | 'affected',
    commitMessage: string
  ) {
    if (
      busy ||
      isSnapshot ||
      rangeChanged ||
      !slots.length ||
      !operationMessageStatus(commitMessage).valid ||
      !encoded ||
      !metadata
    )
      return
    invalidateViews()
    busyRef.current = true
    setBusy(true)
    setError('')
    setWarning('')
    setRunningScope(scope)
    setCorrectionPreview(null)
    setPlotPreview({})
    setPlotPreviewTokens({})
    request('qc', { scope, slots, commit_message: commitMessage })
  }
  function applyFilter(name: ObservationFilter) {
    if (busy) return
    invalidateViews()
    pageRef.current = 0
    setPage(0)
    setShowTable(true)
    request('filter', { name, select_matches: false })
  }

  async function load() {
    if (!stream || isSnapshot) return
    close()
    setBusy(true)
    busyRef.current = true
    pageRef.current = 0
    setPage(0)
    const generation = session.current
    const abort = new AbortController()
    metadataRequest.current = abort
    const credentials = {
      sourceId: stream.sourceId,
      datastreamId: /^\d+$/.test(stream.id)
        ? stream.id
        : `'${stream.id.replace(/'/g, "''")}'`,
      token: getDataSourceToken(stream.endpoint),
    }
    try {
      const response = await fetch(`${basePath}/api/qc/local/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...credentials, action: 'datastream' }),
        signal: abort.signal,
      })
      const data = await response.json()
      if (!response.ok)
        throw new Error(data.error || 'Could not load Datastream configuration')
      if (abort.signal.aborted || generation !== session.current) return
      const configuration = data.datastream as QcDatastream
      const loadedStream: Stream = {
        ...stream,
        ...configuration,
        mode:
          configuration.constraints.length ||
          configuration.qualityEncoding === 'bitmask'
            ? 'bitmask'
            : 'service',
      }
      const defaults = runnableSlots(configuration.constraints)
      const history = bufferSize(
        configuration.constraints,
        configuration.samplingFrequency
      )
      if (history > QC_LIMITS.contextBuffer)
        throw new Error(t('qc.local.history_limit'))
      setStreams((list) =>
        list.map((item, index) =>
          index === Number(selectedStream) ? loadedStream : item
        )
      )
      setSlots(defaults)
      setSelectionStart(start)
      setSelectionEnd(end)
      const instance = new Worker(
        `${basePath}/experiments/pyodide-edit-qc/worker.js`
      )
      worker.current = instance
      instance.onerror = (event) => {
        close()
        setError(event.message)
      }
      instance.onmessage = ({ data }) => {
        if (worker.current !== instance) return
        const { id, type, result } = data
        const rpc = uploadRpc.current.get(id)
        if (rpc) {
          uploadRpc.current.delete(id)
          if (type === 'operation-error' || type === 'error')
            rpc.reject(new Error(result?.message || String(result)))
          else rpc.resolve(result)
          return
        }
        if (type === 'quality-values') {
          try {
            instance.postMessage({
              id,
              type: 'quality-decoded',
              payload: classifyQuality(
                result,
                data.qualityContext
                  ? data.qualityContext.constraints
                  : loadedStream.constraints,
                data.qualityContext
                  ? data.qualityContext.mode
                  : loadedStream.mode
              ),
            })
          } catch (error) {
            instance.postMessage({
              id,
              type: 'quality-decoded',
              payload: { error: String(error) },
            })
          }
          return
        }
        if (type === 'reference-progress') {
          setStatus(t('qc.local.reference_loading', { count: result.count }))
          return
        }
        if (
          [
            'reference-loaded',
            'remove_reference',
            'reference-cancelled',
            'reference-error',
          ].includes(type)
        ) {
          busyRef.current = false
          setBusy(false)
          setReferenceLoading(false)
          referenceStarted.current = false
          setStatus('')
          if (type === 'reference-error') setError(String(result))
          if (type === 'reference-loaded' || type === 'remove_reference') {
            setReferences(result)
            setPlotReferences((previous) =>
              previous.filter((ref) =>
                result.some((item: ReferenceInfo) => item.slot === ref.slot)
              )
            )
            setCorrectionPreview(null)
            setPlotPreview({})
            setPlotPreviewTokens({})
            refreshViews()
          }
          return
        }
        if (type === 'commit-progress' || type === 'export-progress') {
          setStatus(
            t(
              type === 'commit-progress'
                ? 'qc.local.commit_preparing'
                : 'qc.local.commit_export_progress',
              { processed: result.processed, total: result.total }
            )
          )
          return
        }
        if (type === 'commit-prepared') {
          setCommitSummary(result)
          setCommitGroups(null)
          setCommitOperations(null)
          setCommitObservations(null)
          setBusy(false)
          busyRef.current = false
          setStatus('')
          request('commit_groups', { offset: 0, limit: 25 })
          request('commit_operations', { offset: 0, limit: 25 })
          return
        }
        if (
          [
            'commit_groups',
            'commit_observations',
            'commit_operations',
          ].includes(type)
        ) {
          if (latest.current[type] !== id) return
          if (type === 'commit_groups') setCommitGroups(result)
          if (type === 'commit_observations') setCommitObservations(result)
          if (type === 'commit_operations') setCommitOperations(result)
          return
        }
        if (type === 'edit_operation_message') {
          setCommitSummary(null)
          setCommitGroups(null)
          setCommitOperations(null)
          setCommitObservations(null)
          request('prepare_commit')
          return
        }
        if (type === 'commit-error' || type === 'commit-cancelled') {
          setBusy(false)
          busyRef.current = false
          setStatus('')
          if (type === 'commit-error') setError(String(result))
          return
        }
        if (type === 'export-complete') {
          let url: string | null = null
          try {
            const blob = new Blob([result.bytes], {
              type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            })
            url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = result.filename
            document.body.appendChild(anchor)
            anchor.click()
            anchor.remove()
          } catch (error) {
            setError(String(error))
          } finally {
            if (url) {
              const downloadUrl = url
              setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
            }
            setBusy(false)
            busyRef.current = false
            setStatus('')
          }
          return
        }
        if (type === 'drift_definition') {
          if (latest.current.drift_definition === id) setDriftDefinition(result)
          return
        }
        if (type === 'operation_message') {
          if (latest.current.operation_message !== id) return
          setQcMessage(result.message)
          setQcMessageLoading(false)
          return
        }
        if (type === 'operation-error') {
          busyRef.current = false
          setBusy(false)
          setStatus('')
          setError(typeof result === 'string' ? result : result.message)
          if (result.operation === 'operation_message') {
            setQcMessageLoading(false)
            closeQcDialog()
            return
          }
          if (
            result.operation === 'persistence_page' ||
            [
              'commit_groups',
              'commit_observations',
              'commit_operations',
              'edit_operation_message',
              'bulk_page',
            ].includes(result.operation)
          )
            return
          if (
            ['correction_preview', 'apply_correction'].includes(
              result.operation
            )
          ) {
            setCorrectionPreview(null)
            setPlotPreview({})
            setPlotPreviewTokens({})
          }
          refreshViews()
          return
        }
        if (
          [
            'correction_preview',
            'apply_correction',
            'discard_correction',
            'reset_workspace',
            'navigate',
            'focus_observation',
            'inspection_context',
          ].includes(type)
        ) {
          if (type !== 'inspection_context') {
            setStatus('')
            busyRef.current = false
            setBusy(false)
          }
          if (result.state) updateWorkspace(result.state)
          if (type === 'correction_preview') setCorrectionPreview(result)
          if (
            [
              'apply_correction',
              'discard_correction',
              'reset_workspace',
            ].includes(type)
          ) {
            setCorrectionPreview(null)
            setPlotPreview({})
            setPlotPreviewTokens({})
          }
          if (type === 'navigate' || type === 'focus_observation') {
            setNavigation(result)
            navigationRef.current = result
            setTableFocusKey(result.focus)
            if (result.range) {
              viewportRange.current = {
                start: result.range[0],
                end: result.range[1],
              }
              setViewCommand((previous) => ({
                range: result.range,
                version: (previous?.version ?? 0) + 1,
              }))
            }
            pageRef.current = Math.floor((result.offset ?? 0) / PAGE_SIZE)
          }
          if (type === 'apply_correction' && result.nextNavigation) {
            busyRef.current = true
            setBusy(true)
            request('navigate', result.nextNavigation)
          } else refreshViews(result.state)
          return
        }
        if (type === 'qc-progress') {
          setStatus(
            t(
              result.unit === 'checks'
                ? 'qc.local.qc_checks_progress'
                : 'qc.local.qc_progress',
              {
                processed: result.processed,
                total: result.total,
              }
            )
          )
          return
        }
        if (
          type === 'qc-complete' ||
          type === 'qc-cancelled' ||
          type === 'qc-error'
        ) {
          busyRef.current = false
          setBusy(false)
          setRunningScope(null)
          setStatus('')
          if (type === 'qc-complete') {
            updateWorkspace(result.state)
            setSelection(result.state.selection)
            setStatus(t('qc.local.completed', { count: result.checked }))
            setWarning((result.warnings ?? []).join('; '))
            refreshViews(result.state)
          } else {
            if (type === 'qc-cancelled') setStatus(t('qc.local.cancelled'))
            setError(type === 'qc-error' ? String(result) : '')
            refreshViews()
          }
          return
        }
        if (type === 'progress') {
          setStatus(
            result.count === undefined
              ? t('qc.local.initializing')
              : t('qc.local.loading', { count: result.count })
          )
          return
        }
        if (type === 'error') {
          close()
          setError(String(result))
          return
        }
        if (
          ['series', 'page', 'select', 'filter', 'overview'].includes(type) &&
          latest.current[type] !== id
        )
          return
        if (type === 'loaded') {
          setMetadata(result)
          updateWorkspace(result.state)
          busyRef.current = false
          setLoadedRange({ start, end })
          setBusy(false)
          setStep(2)
          setStatus('')
          request('series')
          request('page', { offset: 0, limit: PAGE_SIZE })
        } else if (type === 'overview') {
          setOverview(result)
        } else if (type === 'series') {
          setPlotReferences(result.references ?? [])
          setPlotPreview(result.preview ?? {})
          setPlotPreviewRuns(result.previewRuns)
          setPlotPreviewTokens(result.previewTokens ?? {})
          request(
            'overview',
            qualityScopeRef.current === 'visible' ? viewportRange.current : {}
          )
          const viewRows = chartRows(result.points, result.observations)
          setPlotRows(viewRows)
          setPlotDrafts(boundedDrafts(viewRows, result.drafts))
          setOriginalQualityBuckets(result.originalQualityBuckets)
          setPlotSelected(
            result.observations
              .filter((row: [number, unknown, boolean]) => row[2])
              .map((row: [number]) => String(row[0]))
          )
          setQualityBuckets(result.qualityBuckets)
          setReviewBuckets(result.reviewBuckets ?? [])
        } else if (type === 'page') {
          const viewRows = result.rows.map(
            (fields: Record<string, string>, index: number) =>
              exactRow(fields, result.indices[index])
          )
          setRows(viewRows)
          setWorkspaceState((previous) =>
            previous ? { ...previous, filteredCount: result.total } : previous
          )
          setTableDrafts(boundedDrafts(viewRows, result.drafts))
          setTableSelected(result.selected)
          setPage(Math.floor(result.offset / PAGE_SIZE))
          pageRef.current = Math.floor(result.offset / PAGE_SIZE)
        } else if (type === 'select' || type === 'filter') {
          setSelection(result)
          updateWorkspace(result.state)
          setTableFocusKey(null)
          if (result.focus != null) setShowTable(true)
          pageRef.current =
            result.focus != null ? Math.floor(result.offset / PAGE_SIZE) : 0
          request('series', viewportRange.current)
          request('page', {
            offset: pageRef.current * PAGE_SIZE,
            limit: PAGE_SIZE,
            focus: result.focus != null,
          })
        } else if (type === 'released') close()
      }
      request('load', {
        api: `${window.location.origin}${basePath}/api/qc/local/observations`,
        missingValues: Array.from(NO_DATA_VALUES),
        historySize:
          loadedStream.mode === 'bitmask' && defaults.length
            ? Math.max(0, history - 1)
            : 0,
        configuration: {
          primary: { ...data.descriptor, thing: loadedStream.thing },
          temporalExtent: [
            new Date(utcTimestamp(start)).toISOString(),
            new Date(utcTimestamp(end)).toISOString(),
          ],
          commitMessageCombinedLimit: COMBINED_MESSAGE_LIMIT,
          constraints: configuration.constraints,
          samplingFrequency: configuration.samplingFrequency,
          qualityMode: loadedStream.mode,
          runnableSlots: defaults,
          classifications: classifyQuality(
            [[0, 'null']],
            loadedStream.constraints,
            loadedStream.mode
          ),
        },
        selection: {
          ...credentials,
          start: new Date(utcTimestamp(start)).toISOString(),
          end: new Date(utcTimestamp(end)).toISOString(),
          versions: 'auto',
        },
      })
    } catch (error) {
      if (abort.signal.aborted || generation !== session.current) return
      close()
      setError(String(error))
    }
  }

  async function addReference(index: number) {
    if (busyRef.current || !metadata || isSnapshot) return
    const choice = streams[index]
    const slot = ['ref1', 'ref2'].find(
      (key) => !references.some((ref) => ref.slot === key)
    )
    if (!choice || !slot) return
    const abort = new AbortController()
    metadataRequest.current = abort
    const generation = session.current
    referenceStarted.current = false
    setReferenceLoading(true)
    busyRef.current = true
    setBusy(true)
    setError('')
    setStatus(t('qc.local.reference_loading', { count: 0 }))
    invalidateViews()
    const credentials = {
      sourceId: choice.sourceId,
      datastreamId: /^\d+$/.test(choice.id)
        ? choice.id
        : `'${choice.id.replace(/'/g, "''")}'`,
      token: getDataSourceToken(choice.endpoint),
    }
    try {
      const response = await fetch(`${basePath}/api/qc/local/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...credentials, action: 'datastream' }),
        signal: abort.signal,
      })
      const data = await response.json()
      if (!response.ok)
        throw new Error(data.error || 'Could not load reference configuration')
      if (abort.signal.aborted || generation !== session.current) return
      const constraints = data.datastream.constraints
      const mode =
        constraints.length || data.datastream.qualityEncoding === 'bitmask'
          ? 'bitmask'
          : 'service'
      referenceStarted.current = true
      request('reference_load', {
        slot,
        descriptor: {
          ...data.descriptor,
          classifications: classifyQuality([[0, 'null']], constraints, mode),
        },
        qualityContext: { constraints, mode },
        api: `${window.location.origin}${basePath}/api/qc/local/observations`,
        selection: credentials,
      })
    } catch (error) {
      if (generation === session.current) {
        if (!abort.signal.aborted) setError(String(error))
        busyRef.current = false
        setBusy(false)
        setReferenceLoading(false)
        setStatus('')
      }
    } finally {
      if (metadataRequest.current === abort) metadataRequest.current = null
      if (
        abort.signal.aborted &&
        generation === session.current &&
        !referenceStarted.current
      ) {
        busyRef.current = false
        setBusy(false)
        setReferenceLoading(false)
        setStatus('')
      }
    }
  }

  const activeFilter = workspaceState?.activeFilter ?? 'all'
  const filteredCount = workspaceState?.filteredCount ?? metadata?.count ?? 0
  const revalidation = workspaceState?.revalidation
  const progress = t('qc.workflow.progress', { step, total: STEPS.length })

  return (
    <main
      ref={mainRef}
      className="flex min-h-[calc(100dvh-2.75rem)] w-full min-w-0 flex-col gap-2 bg-default-50 px-3 py-2 lg:px-5"
      style={{
        paddingBottom: 'calc(var(--qc-navigation-height, 5rem) + .5rem)',
      }}
    >
      <header className="flex items-center gap-2">
        <Button
          size="sm"
          isIconOnly
          variant="light"
          className="h-7 w-6 min-w-6"
          aria-label={t('general.back')}
          isDisabled={busy || !!uploadStatus?.locked}
          onPress={() => router.push('/')}
        >
          <span
            aria-hidden="true"
            className="size-2 rotate-45 border-b border-l"
          />
        </Button>
        <h1 className="text-base font-semibold sm:text-lg">
          {t('qc.workflow.title')}
        </h1>
      </header>
      <nav
        aria-label={t('qc.workflow.steps_label')}
        className="overflow-x-auto"
      >
        <ol className="flex min-w-[650px] gap-3 pb-px">
          {STEPS.map((name, index) => (
            <li key={name} className="min-w-0 flex-1">
              <button
                type="button"
                {...stepButtonSessionProps}
                aria-current={step === index + 1 ? 'step' : undefined}
                disabled={
                  busy ||
                  discovering ||
                  !!uploadStatus?.locked ||
                  (index === 4 && !!correctionPreview) ||
                  (index >= 1 && (!metadata || rangeChanged))
                }
                onClick={() => goToStep(index + 1)}
                className={`flex w-full items-center gap-2 border-b px-1 pb-1.5 text-left text-sm disabled:cursor-default ${step === index + 1 ? 'border-primary font-semibold text-primary' : 'border-default-300 text-default-600'}`}
              >
                <span
                  className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs ${step >= index + 1 ? 'bg-primary text-primary-foreground' : 'bg-default-100'}`}
                >
                  {index + 1 < step ? (
                    <span
                      aria-hidden="true"
                      className="mb-0.5 h-1.5 w-2.5 -rotate-45 border-b-2 border-l-2"
                    />
                  ) : (
                    index + 1
                  )}
                </span>
                {t(
                  name === 'review'
                    ? 'qc.local.commit_title'
                    : `qc.workflow.steps.${name}`
                )}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {metadata && step > 1 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-default-100 px-2 py-1 text-xs tabular-nums">
          <strong className="rounded bg-default-200/60 px-2 py-0.5 wrap-anywhere">
            {stream?.thing ? `${stream.thing} / ` : ''}
            {stream?.name}
          </strong>
          <span>
            {formatObservationTime(
              loadedRange?.start ?? start,
              utcOffset,
              true
            )}{' '}
            → {formatObservationTime(loadedRange?.end ?? end, utcOffset, true)}
          </span>
          <span>UTC{formatUtcOffset(utcOffset)}</span>
          <span>
            {t(
              stream?.mode === 'service'
                ? 'qc.workflow.mode_service'
                : 'qc.workflow.mode_existing'
            )}
          </span>
          <span className="sm:ml-auto">
            {t('qc.local.observations_count', { count: metadata.count })}
          </span>
          <span className="border-l border-default-300 pl-4">{progress}</span>
        </div>
      )}
      {isSnapshot && (
        <div className="flex items-center gap-3 rounded bg-warning-50 p-3 text-sm">
          {t('qc.live_only')}
          <Button size="sm" onPress={clearSnapshot}>
            {t('qc.return_live')}
          </Button>
        </div>
      )}
      <div
        role="status"
        aria-live="polite"
        className="space-y-1 text-xs empty:hidden"
      >
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {warning && <p className="text-warning-700">{warning}</p>}
        {!busy && status && <p className="text-default-500">{status}</p>}
        {rangeChanged && (
          <p className="text-warning-700">{t('qc.reload_range')}</p>
        )}
        {(busy || discovering) && (
          <span className="inline-flex items-center gap-2">
            <Spinner size="sm" />
            {status || t('general.loading')}
          </span>
        )}
      </div>
      {step === 1 && (
        <section className="w-full space-y-4 rounded-lg border border-default-200 bg-content1 p-4 lg:p-5">
          <div>
            <h2 className="text-base font-semibold">
              {t('qc.workflow.steps.choose')}
            </h2>
            <p className="mt-1 text-sm text-default-500">
              {t('qc.local.hint')}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              {t('qc.source')}
              <select
                className={control}
                autoComplete="off"
                value={sourceId}
                disabled={locked}
                onChange={(event) => {
                  close()
                  setSourceId(event.target.value)
                  setSelectedStream('')
                  setStart('')
                  setEnd('')
                }}
              >
                <option value="">{t('qc.choose_source')}</option>
                {sources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t('qc.datastream')}
              <select
                className={control}
                autoComplete="off"
                value={selectedStream}
                disabled={locked || !sourceId}
                onChange={(event) => {
                  close()
                  setSelectedStream(event.target.value)
                  const item = streams[Number(event.target.value)]
                  if (item && event.target.value !== '') {
                    const range = getLiveDefaultWindow(item.phenomenonTime)
                    setStart(range.startIso)
                    setEnd(range.endIso)
                  }
                }}
              >
                <option value="">{t('qc.choose_datastream')}</option>
                {editableStreams.map(({ item, index }) => (
                  <option key={index} value={index}>
                    {item.thing ? `${item.thing} / ` : ''}
                    {item.name}
                    {item.unit ? ` (${item.unit})` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!discovering && sourceId && !editableStreams.length && !error && (
            <p className="text-sm text-default-500">
              {t('qc.workflow.no_constrained_streams')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {[1, 7, 30, 365].map((days) => (
              <Button
                key={days}
                size="sm"
                variant="flat"
                isDisabled={locked}
                onPress={() => {
                  const anchor = Date.now()
                  setStart(new Date(anchor - days * 86400000).toISOString())
                  setEnd(new Date(anchor).toISOString())
                }}
              >
                {t('qc.workflow.last_days', { count: days })}
              </Button>
            ))}
          </div>
          <UtcDateRangeInputs
            start={start}
            end={end}
            utcOffset={utcOffset}
            onStartChange={setStart}
            onEndChange={setEnd}
            onOffsetChange={setUtcOffset}
            disabled={locked}
            controlClassName={control}
          />
        </section>
      )}
      {metadata && (
        <div className={step === 1 || step === 5 ? 'hidden' : 'space-y-2'}>
          <div className={step >= 3 ? 'space-y-2' : 'hidden'}>
            <div className={step === 4 ? 'hidden' : 'contents'}>
              <CorrectionNavigator
                navigation={navigation}
                disabled={busy}
                utcOffset={utcOffset}
                onNavigate={(payload) => performOperation('navigate', payload)}
                onSelectFocus={() => {
                  if (navigation?.focus)
                    request('select', { add: [navigation.focus] })
                }}
              />
              <ReferenceDatastreams
                options={streams}
                references={references}
                visible={referenceVisible}
                disabled={busy || isSnapshot}
                primaryIndex={Number(selectedStream)}
                onAdd={addReference}
                onRemove={(slot) =>
                  performOperation('remove_reference', { slot })
                }
                onVisible={changeReferenceVisibility}
              />
            </div>
            <CorrectionToolbar
              mode={step === 4 ? 'review' : 'correction'}
              references={references}
              selected={selection.count}
              utcOffset={utcOffset}
              selectionInterval={workspaceState?.selection.interval}
              selectionRevision={workspaceState?.selection.revision}
              workspaceRevision={workspaceState?.revision}
              driftDefinition={driftDefinition}
              onDriftDefinition={request}
              pending={workspaceState?.revalidation?.observations ?? 0}
              modified={workspaceState?.modifiedCount ?? 0}
              disabled={busy || isSnapshot || !encoded}
              preview={correctionPreview}
              onRequest={performOperation}
            />
          </div>
          <div className={step === 4 ? 'hidden' : undefined}>
            <CompactQcChecks
              constraints={stream?.constraints ?? []}
              slots={slots}
              onSlots={setSlots}
              disabled={busy || isSnapshot}
              metrics={
                <dl className="flex flex-wrap tabular-nums xl:[&>div]:flex-1">
                  <div
                    className="border-l border-default-300 px-4"
                    title={t('qc.local.pending_checks', {
                      count: revalidation?.checks ?? 0,
                      remaining: Object.entries(revalidation?.bySlot ?? {})
                        .filter(([slot]) => !slots.includes(Number(slot)))
                        .reduce((sum, [, count]) => sum + count, 0),
                    })}
                  >
                    <dt className="text-xs">
                      {t('qc.local.pending_checks_label')}
                    </dt>
                    <dd
                      className={`text-lg font-semibold ${revalidation?.checks ? 'text-warning-700' : ''}`}
                    >
                      {(revalidation?.checks ?? 0).toLocaleString()}
                    </dd>
                  </div>
                  <div
                    className="border-l border-default-300 px-4"
                    title={t('qc.local.run_affected_help')}
                  >
                    <dt className="text-xs">
                      {t('qc.local.affected_observations')}
                    </dt>
                    <dd className="text-lg font-semibold">
                      {(revalidation?.observations ?? 0).toLocaleString()}
                    </dd>
                  </div>
                  <div className="border-l border-default-300 px-4">
                    <dt className="text-xs">
                      {t('qc.local.selected_observations')}
                    </dt>
                    <dd className="text-lg font-semibold">
                      {selection.count.toLocaleString()}
                    </dd>
                  </div>
                </dl>
              }
            >
              <Button
                size="sm"
                variant="bordered"
                isDisabled={
                  busy ||
                  isSnapshot ||
                  !encoded ||
                  !slots.length ||
                  !selection.count
                }
                isLoading={runningScope === 'selected'}
                title={t('qc.workflow.run_stored', { count: selection.count })}
                onPress={() => prepareChecks('selected')}
              >
                {t('qc.local.run_selected', { count: selection.count })}
              </Button>
              <Button
                size="sm"
                variant="bordered"
                isDisabled={
                  busy ||
                  isSnapshot ||
                  !encoded ||
                  !slots.length ||
                  !metadata.count
                }
                isLoading={runningScope === 'all'}
                title={t('qc.workflow.run_all_stored', {
                  count: metadata.count,
                })}
                onPress={() => prepareChecks('all')}
              >
                {t('qc.local.run_all', { count: metadata.count })}
              </Button>
              <Button
                size="sm"
                color="primary"
                isDisabled={
                  busy ||
                  isSnapshot ||
                  !encoded ||
                  !slots.some(
                    (slot) =>
                      (workspaceState?.revalidation?.bySlot[String(slot)] ??
                        0) > 0
                  )
                }
                isLoading={runningScope === 'affected'}
                title={t('qc.local.run_affected_help')}
                onPress={() => prepareChecks('affected')}
              >
                {t('qc.local.run_affected', {
                  count: workspaceState?.revalidation?.observations ?? 0,
                })}
              </Button>
            </CompactQcChecks>
          </div>
          <dialog
            ref={qcDialog}
            onClose={closeQcDialog}
            onCancel={closeQcDialog}
            aria-label={t('qc.local.confirm_run')}
            className="fixed m-auto w-96 max-w-[calc(100vw-24px)] space-y-3 rounded-lg border border-default-200 bg-content1 p-4 text-sm text-foreground shadow-xl backdrop:bg-black/30"
          >
            <strong>{t('qc.local.confirm_run')}</strong>
            {qcScope === 'affected' && (
              <p className="text-xs text-default-500">
                {t('qc.local.run_affected_help')}
              </p>
            )}
            <label className="flex flex-col gap-1">
              {t('qc.local.operation_message')}
              <textarea
                aria-label={t('qc.local.operation_message')}
                className="rounded border border-default-200 bg-content1 p-2 text-sm"
                rows={4}
                value={qcMessage}
                disabled={qcMessageLoading || busy}
                onChange={(event) => setQcMessage(event.target.value)}
                required
              />
            </label>
            <p
              aria-live="polite"
              className={`text-xs ${qcMessageStatus.error ? 'text-danger' : 'text-default-500'}`}
            >
              {qcMessageStatus.bytes}/{OPERATION_MESSAGE_BYTES}{' '}
              {t('qc.local.message_bytes')}
              {qcMessageStatus.error
                ? ` · ${t(`qc.local.message_error_${qcMessageStatus.error}`)}`
                : ''}
            </p>
            <div className="flex gap-2">
              <Button
                size="sm"
                color="primary"
                isDisabled={busy || qcMessageLoading || !qcMessageStatus.valid}
                onPress={() => {
                  if (qcScope) {
                    runChecks(qcScope, qcMessage)
                    closeQcDialog()
                  }
                }}
              >
                {t('qc.local.confirm_run')}
              </Button>
              <Button size="sm" variant="flat" onPress={closeQcDialog}>
                {t('general.cancel')}
              </Button>
            </div>
          </dialog>

          <div className="h-[320px] min-h-[280px] resize-y overflow-hidden rounded-lg border border-default-200 bg-content1 lg:h-[294px]">
            <QcGraph
              rows={plotRows}
              references={step === 4 ? undefined : visibleReferenceSeries}
              reviewBuckets={reviewBuckets}
              onReferenceVisibility={changeReferenceVisibility}
              navigation={viewCommand}
              focusedKey={navigation?.focus ?? null}
              preview={plotPreview}
              previewRuns={
                correctionPreview?.operation === 'drift'
                  ? plotPreviewRuns
                  : undefined
              }
              previewTokens={plotPreviewTokens}
              drafts={drafts}
              constraints={stream?.constraints ?? []}
              checkCount={stream?.constraints?.length ?? 0}
              serviceMode={stream?.mode === 'service'}
              unit={stream?.unit}
              utcOffset={utcOffset}
              encoded={encoded}
              originalEncoded={encoded}
              selected={plotSelected}
              selectionModifiers={step === 3}
              onSelect={(keys, mode) => {
                if (busyRef.current) return
                invalidateViews()
                setBrushSelection(false)
                const validKeys = keys.filter((key) => /^\d+$/.test(key))
                if (step === 3) {
                  const key = validKeys[0]
                  const anchor = chartSelectionAnchor.current
                  if (key) chartSelectionAnchor.current = key
                  if (mode === 'range' && key) {
                    request(
                      'select',
                      anchor
                        ? { range_anchor: { anchor, target: key } }
                        : { add: [key] }
                    )
                  } else {
                    request(
                      'select',
                      mode === 'toggle'
                        ? { toggle: validKeys }
                        : { keys: validKeys }
                    )
                  }
                } else {
                  request('select', { keys: validKeys, focus: true })
                }
              }}
              viewport={viewport}
            />
          </div>
          <div className="divide-y divide-default-200 rounded-lg border border-default-200 bg-content1 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:divide-x lg:divide-y-0">
            <QualityOverview
              overview={overview}
              scope={qualityScope}
              onScope={setQualityScope}
              onSelect={selectCategory}
              disabled={busy}
            />
            {encoded && (
              <QualityOverview
                human
                overview={overview}
                scope={qualityScope}
                onScope={setQualityScope}
                onSelect={selectCategory}
                disabled={busy}
              />
            )}
            <button
              type="button"
              disabled={busy || !overview.changed}
              className="flex flex-col items-start gap-1 px-4 py-2 text-left text-sm font-semibold enabled:hover:bg-default-100 lg:col-start-3"
              title={t('qc.local.select_category')}
              onClick={() => selectCategory('changed')}
            >
              {t('qc.workflow.filters.changed')}
              <span className="tabular-nums text-primary">
                {overview.changed.toLocaleString()}
              </span>
            </button>
          </div>
          <section className="space-y-1.5">
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs"
              role="group"
              aria-label={t('qc.local.observation_selection')}
            >
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2">
                  <strong>{t('qc.local.filters_label')}</strong>
                  <select
                    className="max-w-[65vw] rounded border border-default-200 bg-content1 px-2 py-1 text-xs"
                    disabled={busy}
                    value={activeFilter}
                    onChange={(event) =>
                      applyFilter(event.target.value as ObservationFilter)
                    }
                  >
                    {observationFilters.map((name) => (
                      <option key={name} value={name}>
                        {t(filterLabelKey(name))} ·{' '}
                        {(workspaceState?.counts[name] ?? 0).toLocaleString()}
                      </option>
                    ))}
                  </select>
                </label>
                {activeFilter !== 'all' && (
                  <button
                    type="button"
                    disabled={busy}
                    className="inline-flex items-center gap-2 rounded-md bg-warning-100 px-2 py-1 font-medium text-warning-800 hover:bg-warning-200"
                    aria-label={`${t('qc.local.clear_filter')}: ${t(filterLabelKey(activeFilter))}`}
                    onClick={() => applyFilter('all')}
                  >
                    {t(filterLabelKey(activeFilter))}
                    <span aria-hidden="true">×</span>
                  </button>
                )}
              </div>
              <div className="order-last ml-auto flex flex-wrap items-center gap-2 tabular-nums">
                <span>
                  {t('qc.local.observations_showing', {
                    count: filteredCount,
                    total: metadata.count,
                  })}
                </span>
                <span>
                  {t('qc.local.selected_observations')}{' '}
                  <strong className="text-primary">
                    {selection.count.toLocaleString()}
                  </strong>
                </span>
                <button
                  type="button"
                  className="text-primary disabled:opacity-50"
                  disabled={busy || !selection.count}
                  onClick={() => {
                    setBrushSelection(false)
                    request('select', { keys: [] })
                  }}
                >
                  {t('qc.clear_selection')}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1 [&_button]:h-7">
                {step === 3 && (
                  <select
                    className="max-w-[65vw] rounded border border-default-200 bg-content1 px-2 py-1 text-xs"
                    aria-label={t('qc.local.select_by')}
                    value=""
                    disabled={busy}
                    onChange={(event) => {
                      const category = event.target.value
                      if (!category || busyRef.current) return
                      invalidateViews()
                      setBrushSelection(false)
                      request('select', { category, ...viewportRange.current })
                    }}
                  >
                    <option value="">{t('qc.local.select_by')}</option>
                    {selectionConditions.map((category) => (
                      <option key={category} value={category}>
                        {t(`qc.local.selection_condition.${category}`)}
                      </option>
                    ))}
                  </select>
                )}
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={busy}
                  onPress={() => {
                    setBrushSelection(false)
                    request('select', { all: true })
                  }}
                >
                  {t('qc.local.select_all_short')}
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={busy}
                  onPress={() => {
                    setBrushSelection(false)
                    request('select', { filtered: true })
                  }}
                >
                  {t('qc.local.select_filtered_short')}
                </Button>
                <div className={step === 4 ? 'hidden' : 'contents'}>
                  <Popover
                    isOpen={intervalOpen}
                    onOpenChange={setIntervalOpen}
                    placement="bottom-start"
                  >
                    <PopoverTrigger>
                      <Button size="sm" variant="flat" isDisabled={busy}>
                        {t('qc.local.select_interval_short')}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[36rem] max-w-[calc(100vw-24px)] p-3">
                      <div
                        className="space-y-2"
                        aria-label={t('qc.local.select_interval_short')}
                      >
                        <UtcDateRangeInputs
                          start={selectionStart}
                          end={selectionEnd}
                          utcOffset={utcOffset}
                          onStartChange={setSelectionStart}
                          onEndChange={setSelectionEnd}
                          onOffsetChange={setUtcOffset}
                          disabled={busy}
                        />
                        <Button
                          size="sm"
                          color="primary"
                          isDisabled={
                            busy ||
                            !Number.isFinite(utcTimestamp(selectionStart)) ||
                            !Number.isFinite(utcTimestamp(selectionEnd)) ||
                            utcTimestamp(selectionStart) >
                              utcTimestamp(selectionEnd)
                          }
                          onPress={() => {
                            invalidateViews()
                            setBrushSelection(false)
                            setIntervalOpen(false)
                            request('select', {
                              start: utcTimestamp(selectionStart),
                              end: utcTimestamp(selectionEnd),
                              focus: true,
                            })
                          }}
                        >
                          {t('general.apply')}
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
                <button
                  type="button"
                  className="px-2 text-primary hover:underline"
                  aria-expanded={showTable}
                  onClick={() => setShowTable(!showTable)}
                >
                  {t(
                    showTable
                      ? 'qc.workflow.hide_table'
                      : 'qc.workflow.show_table'
                  )}
                </button>
              </div>
            </div>
            {showTable && (
              <div className={styles.table}>
                <QcTable
                  compact
                  focusKey={tableFocusKey}
                  rows={rows}
                  totalRows={filteredCount}
                  drafts={drafts}
                  constraints={stream?.constraints ?? []}
                  selected={tableSelected}
                  onSelectObservation={
                    step === 3 ? selectTableObservation : undefined
                  }
                  onFocusRow={(key) => {
                    if (busy) return
                    if (step >= 3) {
                      performOperation('focus_observation', {
                        key,
                        duration: navigation?.range
                          ? navigation.range[1] - navigation.range[0]
                          : 604800000,
                      })
                      return
                    }
                    invalidateViews()
                    setBrushSelection(false)
                    request('select', { keys: [key], focus: true })
                  }}
                  onSelect={(keys) => {
                    setBrushSelection(false)
                    request('select', {
                      add: keys.filter((key) => !tableSelected.includes(key)),
                      remove: tableSelected.filter(
                        (key) => !keys.includes(key)
                      ),
                    })
                  }}
                  onEdit={noAction}
                  onReview={noAction}
                  disabled={busy}
                  editable={false}
                  reviewable={false}
                  serviceMode={stream?.mode === 'service'}
                  unit={stream?.unit}
                  utcOffset={utcOffset}
                  encoded={encoded}
                  originalEncoded={encoded}
                  page={page}
                  onPage={(next) => {
                    pageRef.current = next
                    latest.current.page = -1
                    request('page', {
                      offset: next * PAGE_SIZE,
                      limit: PAGE_SIZE,
                    })
                  }}
                />
              </div>
            )}
          </section>
        </div>
      )}
      {metadata && step === 5 && (
        <ReviewCommit
          summary={commitSummary}
          upload={uploadStatus}
          onCommit={isSnapshot ? undefined : persist}
          onStop={stopUpload}
          onFinishUpload={finishUpload}
          groups={commitGroups}
          operations={commitOperations}
          observations={commitObservations}
          disabled={busy}
          utcOffset={utcOffset}
          onRequest={performOperation}
          onExport={(mode) => {
            if (busyRef.current) return
            busyRef.current = true
            setBusy(true)
            setError('')
            request('export', { mode })
          }}
        />
      )}
      <footer
        ref={footerRef}
        aria-label={t('qc.workflow.navigation')}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-primary/50 bg-default-50 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 [&_button]:h-9 lg:px-5">
          <Button
            size="sm"
            variant="bordered"
            isDisabled={busy || !!uploadStatus?.locked}
            onPress={() => (step === 1 ? router.push('/') : goToStep(step - 1))}
          >
            {t('general.back')}
          </Button>
          {step === 1 && (
            <span className="text-xs text-default-700">{progress}</span>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="bordered"
              isDisabled={!!uploadStatus?.locked && !busy}
              onPress={() => {
                if (uploadActive.current) {
                  stopUpload()
                  return
                }
                if (runningScope || (busy && metadata)) {
                  request('cancel')
                  if (referenceLoading) metadataRequest.current?.abort()
                  setStatus(
                    t(
                      referenceLoading
                        ? 'qc.local.reference_cancelling'
                        : 'qc.local.cancelling'
                    )
                  )
                } else if (busy || !metadata) close()
                else {
                  setBusy(true)
                  request('release')
                }
              }}
            >
              {t(busy ? 'general.cancel' : 'qc.local.close')}
            </Button>
            {step === 1 ? (
              <Button
                size="sm"
                color="primary"
                isLoading={busy}
                isDisabled={
                  locked ||
                  isSnapshot ||
                  selectedStream === '' ||
                  !Number.isFinite(utcTimestamp(start)) ||
                  !Number.isFinite(utcTimestamp(end)) ||
                  utcTimestamp(start) > utcTimestamp(end)
                }
                onPress={() =>
                  metadata && !rangeChanged ? goToStep(2) : load()
                }
              >
                {t('qc.workflow.load_next')}
              </Button>
            ) : (
              step < 5 && (
                <Button
                  size="sm"
                  color="primary"
                  isDisabled={
                    busy || rangeChanged || (step === 4 && !!correctionPreview)
                  }
                  onPress={() => goToStep(step + 1)}
                >
                  {t(
                    step === 2
                      ? 'qc.workflow.next.correct'
                      : step === 3
                        ? 'qc.workflow.next.validate'
                        : 'qc.local.commit_next'
                  )}
                  <span aria-hidden="true" className="hidden sm:inline">
                    →
                  </span>
                </Button>
              )
            )}
          </div>
        </div>
      </footer>
    </main>
  )
}
