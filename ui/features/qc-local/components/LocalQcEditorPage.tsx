'use client'

import {
  fieldClassNames,
  selectProps,
} from '@/features/forms/components/wizard/primitives'
import MapChecklistFilter from '@/features/map/components/MapChecklistFilter'
import { datastreamChecklistGroups } from '@/features/map/lib/datastreamChecklist'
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
  formatUtcOffset,
  toOffsetInput,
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
import {
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from '@heroui/dropdown'
import { Modal, ModalBody, ModalContent } from '@heroui/modal'
import { Select, SelectItem } from '@heroui/select'
import { Spinner } from '@heroui/spinner'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'

import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'

import PeriodPicker from '@/components/date-time/PeriodPicker'
import { ChevronDownIcon } from '@/components/icons'
import SplitHandle, { type SplitView } from '@/components/layout/SplitHandle'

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
// Firefox can restore a stale disabled state on native buttons before hydration.
const stepButtonSessionProps = { autoComplete: 'off' }
const noAction = () => {}
// Page height outside chart and table (header, toolbars, summary, filters,
// pagination, footer). shortcut: a measured constant; measure it if the layout changes.
const SPLIT_OVERHEAD = 366
type Stream = {
  id: string
  name: string
  thing: string
  unit: string
  /** Observed property name, for the chart's y axis. */
  property?: string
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
  // The quick range shown until the dates are edited by hand.
  const [quickRange, setQuickRange] = useState('')
  const editableStreams = useMemo(
    () =>
      streams.flatMap((item, index) =>
        item.sourceId === sourceId && hasStoredConstraints(item)
          ? [{ item, index }]
          : []
      ),
    [streams, sourceId]
  )
  const streamOptions = editableStreams.map(({ item, index }) => ({
    key: String(index),
    label: `${item.name}${item.unit ? ` (${item.unit})` : ''}`,
  }))
  const [selectedStream, setSelectedStream] = useState('')
  const [streamQuery, setStreamQuery] = useState('')
  // The map's datastream filter content: by source, "NAME (#id) · Thing".
  const streamGroups = datastreamChecklistGroups(
    editableStreams.map(({ item, index }) => ({
      key: String(index),
      name: item.name,
      id: item.id,
      thing: item.thing,
      sourceKey: item.sourceId,
      sourceLabel:
        sources.find((source) => source.id === item.sourceId)?.name ??
        item.sourceId,
      extra: `${item.property ?? ''} ${item.unit}`,
      selected: String(index) === selectedStream,
    })),
    streamQuery
  )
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
  const [overview, setOverview] = useState<Overview>({
    total: 0,
    counts: {},
    changed: 0,
  })
  const [workspaceState, setWorkspaceState] = useState<WorkspaceState | null>(
    null
  )
  const [plotDrafts, setPlotDrafts] = useState<Drafts>({})
  const [tableDrafts, setTableDrafts] = useState<Drafts>({})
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
  const [split, setSplit] = useState<SplitView>('both')
  const showTable = split !== 'chart'
  const showChart = split !== 'table'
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
    setOverview({ total: 0, counts: {}, changed: 0 })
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
    [invalidateViews, request, setBrushSelection]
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
  // The summary counts what the chart shows: zoom narrows it, reset widens it.
  useEffect(() => {
    if (metadata) request('overview', viewportRange.current)
  }, [metadata, request])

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
    // beforeunload misses client-side links (logo, navbar): confirm those too.
    // Capture phase on document runs before Next's Link handler.
    const confirmLink = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[href]')
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target === '_blank' ||
        link.origin !== window.location.origin ||
        window.confirm(t('qc.local.leave_upload'))
      )
        return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('click', confirmLink, true)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('click', confirmLink, true)
    }
  }, [uploadStatus?.locked, t])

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

  // An empty Selected list is useless: clearing goes back to All.
  function clearSelection() {
    setBrushSelection(false)
    request('select', { keys: [] })
    if (activeFilter === 'selected') {
      pageRef.current = 0
      setPage(0)
      request('filter', { name: 'all', select_matches: false })
    }
  }

  // Show what was picked: the Selected chip turns on, the table lists it.
  function showSelected() {
    pageRef.current = 0
    setPage(0)
    request('filter', { name: 'selected', select_matches: false })
  }

  function selectCategory(category: string) {
    if (busy) return
    invalidateViews()
    setBrushSelection(false)
    request('select', {
      category,
      focus: true,
      ...viewportRange.current,
    })
    showSelected()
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
  // A finished operation's status is a passing note.
  useEffect(() => {
    if (busy || !status) return
    const timer = setTimeout(() => setStatus(''), 5000)
    return () => clearTimeout(timer)
  }, [busy, status])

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
    setSplit('both')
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
        property: data.descriptor?.observedProperty?.name || stream.property,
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
            setWarning(
              ((result.warnings ?? []) as string[])
                .map((warning) => {
                  // The QC engine writes English; translate the known message.
                  const rebuilt = warning.match(
                    /^Rebuilt (\d+) unknown quality flags/
                  )
                  return rebuilt
                    ? t('qc.local.rebuilt_flags', { count: Number(rebuilt[1]) })
                    : warning
                })
                .join('; ')
            )
            // The previous filter (often Needs attention) is stale after a run:
            // list what was checked (selected by the worker), or all of it.
            const shown = result.scope === 'all' ? 'all' : 'selected'
            if (result.state.activeFilter !== shown) {
              pageRef.current = 0
              setPage(0)
              request('filter', { name: shown, select_matches: false })
            } else refreshViews(result.state)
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
          request('overview', viewportRange.current)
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
          // A filter zooms the chart to the observations it lists.
          if (type === 'filter' && result.range) {
            viewportRange.current = {
              start: result.range[0],
              end: result.range[1],
            }
            setViewCommand((previous) => ({
              range: result.range,
              version: (previous?.version ?? 0) + 1,
            }))
          }
          // Scroll the table to the first selected row once its page loads.
          setTableFocusKey(result.focus ?? null)
          if (result.focus != null)
            setSplit((current) => (current === 'chart' ? 'both' : current))
          // Without a row to show, stay on the current page (filters reset it before).
          if (result.focus != null)
            pageRef.current = Math.floor(result.offset / PAGE_SIZE)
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

  // Select the observations in an interval and focus it; also keeps it as the next draft.
  const selectInterval = (nextStart: string, nextEnd: string) => {
    invalidateViews()
    setBrushSelection(false)
    request('select', {
      start: utcTimestamp(nextStart),
      end: utcTimestamp(nextEnd),
      focus: true,
    })
    showSelected()
  }

  // Close, or cancel the running work.
  const closeWorkspace = () => {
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
  }
  const canOpen = !(
    locked ||
    isSnapshot ||
    selectedStream === '' ||
    !Number.isFinite(utcTimestamp(start)) ||
    !Number.isFinite(utcTimestamp(end)) ||
    utcTimestamp(start) > utcTimestamp(end)
  )

  // Header period: minutes on the selected clock.
  const clock = (utc: string) =>
    toOffsetInput(utc, utcOffset).slice(0, 16).replace('T', ' ')

  // Opening the workspace (Python environment, then the data) is a modal wait.
  const opening = busy && !metadata

  return (
    <main
      ref={mainRef}
      className="flex min-h-[calc(100dvh-2.75rem)] w-full min-w-0 flex-col gap-2 bg-default-50 px-3 py-2 lg:px-5"
      style={{
        paddingBottom: 'calc(var(--qc-navigation-height, 5rem) + .5rem)',
      }}
    >
      <header className="relative flex items-center gap-2 pb-2 pt-1">
        <h1 className="text-base font-semibold sm:text-lg">
          {t('qc.workflow.title')}
        </h1>
        {metadata && step > 1 && (
          <div className="ml-2 min-w-0 border-l border-default-200 pl-3 leading-tight">
            <p
              className="truncate text-sm font-medium"
              title={`${stream?.thing ? `${stream.thing} / ` : ''}${stream?.name ?? ''} · ${t(stream?.mode === 'service' ? 'qc.workflow.mode_service' : 'qc.workflow.mode_existing')}`}
            >
              {stream?.name}
              {stream?.thing && (
                <span className="font-normal text-default-500">
                  {' '}
                  · {stream.thing}
                </span>
              )}
            </p>
            <p className="truncate text-xs tabular-nums text-default-500">
              {clock(loadedRange?.start ?? start)} →{' '}
              {clock(loadedRange?.end ?? end)} (UTC
              {formatUtcOffset(utcOffset)})
            </p>
          </div>
        )}
        {(busy || discovering) && !opening && (
          <span
            role="status"
            className="ml-2 inline-flex min-w-0 items-center gap-1.5 text-xs text-default-500"
          >
            <Spinner size="sm" classNames={{ wrapper: 'size-3.5' }} />
            <span className="truncate">{status || t('general.loading')}</span>
          </span>
        )}
        <nav aria-label={t('qc.workflow.steps_label')} className="ml-auto">
          <ol className="flex items-center">
            {STEPS.map((name, index) => {
              const label = t(
                name === 'review'
                  ? 'qc.local.commit_title'
                  : `qc.workflow.steps.${name}`
              )
              const current = step === index + 1
              return (
                <li key={name} className="flex items-center">
                  {index > 0 && (
                    <span
                      aria-hidden="true"
                      className={`mx-1 h-px w-5 sm:w-8 ${step > index ? 'bg-primary' : 'bg-default-300'}`}
                    />
                  )}
                  <button
                    type="button"
                    {...stepButtonSessionProps}
                    aria-current={current ? 'step' : undefined}
                    aria-label={label}
                    title={label}
                    disabled={
                      busy ||
                      discovering ||
                      !!uploadStatus?.locked ||
                      (index === 4 && !!correctionPreview) ||
                      (index >= 1 && (!metadata || rangeChanged))
                    }
                    onClick={() => goToStep(index + 1)}
                    className={`flex items-center gap-1.5 rounded-full text-xs enabled:cursor-pointer disabled:cursor-default ${current ? 'font-semibold text-primary' : 'text-default-600'}`}
                  >
                    <span
                      className={`flex size-6 shrink-0 items-center justify-center rounded-full ${step >= index + 1 ? 'bg-primary text-primary-foreground' : 'bg-default-200'}`}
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
                    {current && (
                      <span className="hidden pr-1 sm:inline">{label}</span>
                    )}
                  </button>
                </li>
              )
            })}
          </ol>
        </nav>
        {(busy || discovering) && !opening && (
          <div className="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden rounded-full bg-primary/10">
            <div
              className={`h-full w-1/3 rounded-full bg-primary ${styles.indeterminate}`}
            />
          </div>
        )}
      </header>
      <Modal
        isOpen={opening}
        size="xs"
        hideCloseButton
        isDismissable={false}
        isKeyboardDismissDisabled
        backdrop="blur"
        classNames={{ base: 'bg-transparent shadow-none' }}
      >
        <ModalContent>
          <ModalBody className="flex flex-col items-center gap-3 py-8 text-center">
            <Spinner size="lg" />
            <p role="status" className="text-sm text-default-600">
              {t('general.loading')}
            </p>
          </ModalBody>
        </ModalContent>
      </Modal>
      {isSnapshot && (
        <div className="flex items-center gap-3 rounded bg-warning-50 p-3 text-sm">
          {t('qc.live_only')}
          <Button size="sm" onPress={clearSnapshot}>
            {t('qc.return_live')}
          </Button>
        </div>
      )}
      {/* Messages float above the footer, so they never push the layout. */}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed right-4 z-50 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2 empty:hidden"
        style={{ bottom: 'calc(var(--qc-navigation-height, 5rem) + .75rem)' }}
      >
        {error && (
          <Note tone="danger" onClose={() => setError('')}>
            <span role="alert">{error}</span>
          </Note>
        )}
        {warning && (
          <Note tone="warning" onClose={() => setWarning('')}>
            {warning}
          </Note>
        )}
        {!busy && status && (
          <Note tone="primary" onClose={() => setStatus('')}>
            {status}
          </Note>
        )}
        {rangeChanged && <Note tone="warning">{t('qc.reload_range')}</Note>}
      </div>
      {step === 1 && (
        <section className="mx-auto mt-4 w-full max-w-3xl space-y-6 rounded-medium border border-default-200 bg-content1 p-6">
          <div>
            <h2 className="text-base font-semibold">
              {t('qc.workflow.steps.choose')}
            </h2>
            <p className="mt-0.5 text-xs text-default-500">
              {t('qc.local.hint')}
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Select
              {...selectProps}
              // Firefox restores the hidden select's pre-reload disabled state.
              autoComplete="off"
              // Same look as the datastream picker next to it.
              variant="bordered"
              classNames={{
                ...selectProps.classNames,
                trigger:
                  'h-8 min-h-8 border-medium border-default-200 bg-content1 px-2 shadow-none data-[hover=true]:border-default-400 data-[open=true]:border-default-foreground data-[focus=true]:border-default-foreground',
                // HeroUI darkens a filled value; keep the map trigger's grey.
                value:
                  'text-small text-default-500 group-data-[has-value=true]:text-default-500',
              }}
              label={t('qc.source')}
              labelPlacement="outside"
              placeholder={t('qc.choose_source')}
              selectedKeys={sourceId ? [sourceId] : []}
              isDisabled={locked}
              onChange={(event) => {
                close()
                setSourceId(event.target.value)
                setSelectedStream('')
                setStart('')
                setEnd('')
                setQuickRange('')
              }}
            >
              {sources.map((source) => (
                <SelectItem key={source.id}>{source.name}</SelectItem>
              ))}
            </Select>
            <div className="flex min-w-0 flex-col gap-1">
              <span className={fieldClassNames.label}>
                {t('qc.datastream')}
              </span>
              {/* The map's datastream picker, with a single choice. */}
              <MapChecklistFilter
                className="w-full"
                triggerClassName=""
                selectable={false}
                isDisabled={locked || !sourceId}
                groups={streamGroups}
                search={streamQuery}
                onSearchChange={setStreamQuery}
                name={t('map.datastreams')}
                triggerLabel={
                  streamOptions.find((option) => option.key === selectedStream)
                    ?.label ?? t('qc.choose_datastream')
                }
                allLabel={t('qc.datastream')}
                noneLabel={t('qc.choose_datastream')}
                searchLabel={t('map.datastream_search')}
                emptyLabel={t('map.datastream_no_results')}
                selectedCount={selectedStream ? 1 : 0}
                total={streamOptions.length}
                onToggle={noAction}
                onToggleAll={noAction}
                onToggleResults={noAction}
                onItemSelect={(next) => {
                  if (next === selectedStream) return
                  close()
                  setQuickRange('')
                  setSelectedStream(next)
                  const item = streams[Number(next)]
                  if (item) {
                    const range = getLiveDefaultWindow(item.phenomenonTime)
                    setStart(range.startIso)
                    setEnd(range.endIso)
                  }
                }}
                activeKey={selectedStream}
              />
            </div>
          </div>
          {!discovering && sourceId && !editableStreams.length && !error && (
            <p className="text-xs text-default-500">
              {t('qc.workflow.no_constrained_streams')}
            </p>
          )}
          <PeriodPicker
            start={start}
            end={end}
            utcOffset={utcOffset}
            quickRange={quickRange}
            disabled={locked}
            onChange={(nextStart, nextEnd) => {
              setQuickRange('')
              setStart(nextStart)
              setEnd(nextEnd)
            }}
            onQuickRange={(key, nextStart, nextEnd) => {
              setQuickRange(key)
              setStart(nextStart)
              setEnd(nextEnd)
            }}
            onOffsetChange={setUtcOffset}
          />
          <div className="-mx-6 -mb-6 flex items-center justify-between gap-2 border-t border-default-100 px-6 py-3">
            <Button
              size="sm"
              variant="light"
              isDisabled={!!uploadStatus?.locked && !busy}
              onPress={closeWorkspace}
            >
              {t(busy ? 'general.cancel' : 'qc.local.close')}
            </Button>
            <Button
              size="sm"
              color="primary"
              isLoading={busy}
              isDisabled={!canOpen}
              onPress={() => (metadata && !rangeChanged ? goToStep(2) : load())}
            >
              {t('qc.workflow.load_next')}
            </Button>
          </div>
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
                <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums [&>div]:flex [&>div]:items-baseline [&>div]:gap-1.5 [&_dt]:text-default-500 [&_dd]:font-semibold">
                  <div
                    title={t('qc.local.pending_checks', {
                      count: revalidation?.checks ?? 0,
                      remaining: Object.entries(revalidation?.bySlot ?? {})
                        .filter(([slot]) => !slots.includes(Number(slot)))
                        .reduce((sum, [, count]) => sum + count, 0),
                    })}
                  >
                    <dt>{t('qc.local.pending_checks_label')}</dt>
                    <dd
                      className={revalidation?.checks ? 'text-warning-700' : ''}
                    >
                      {(revalidation?.checks ?? 0).toLocaleString()}
                    </dd>
                  </div>
                  <div title={t('qc.local.run_affected_help')}>
                    <dt>{t('qc.local.affected_observations')}</dt>
                    <dd>
                      {(revalidation?.observations ?? 0).toLocaleString()}
                    </dd>
                  </div>
                  {/* Whole period, as the two above; a click lists them. */}
                  <div>
                    <dt>{t('qc.workflow.filters.changed')}</dt>
                    <dd>
                      <button
                        type="button"
                        disabled={busy || !workspaceState?.counts.changed}
                        className="rounded px-0.5 text-primary enabled:hover:underline disabled:text-inherit"
                        title={t('qc.local.select_category')}
                        onClick={() => applyFilter('changed')}
                      >
                        {(workspaceState?.counts.changed ?? 0).toLocaleString()}
                      </button>
                    </dd>
                  </div>
                </dl>
              }
              aside={<SplitHandle view={split} onView={setSplit} />}
            >
              <Dropdown placement="bottom-start">
                <DropdownTrigger>
                  <Button
                    size="sm"
                    color="primary"
                    variant="flat"
                    // Toolbar action in the check chips' colours (flat primary reads blue); the footer keeps the solid CTA.
                    className="h-7 rounded-full border border-primary/40 bg-primary/10 px-3 text-xs font-medium text-primary data-[hover=true]:bg-primary/20"
                    isDisabled={busy || isSnapshot || !encoded || !slots.length}
                    isLoading={!!runningScope}
                    startContent={
                      !runningScope && (
                        <svg
                          aria-hidden
                          viewBox="0 0 24 24"
                          className="h-3 w-3"
                          fill="currentColor"
                        >
                          <path d="M7 4.5v15l12-7.5z" />
                        </svg>
                      )
                    }
                    endContent={<ChevronDownIcon size={14} />}
                  >
                    {t('qc.run')}
                  </Button>
                </DropdownTrigger>
                <DropdownMenu
                  aria-label={t('qc.run')}
                  disabledKeys={[
                    ...(!slots.some(
                      (slot) =>
                        (workspaceState?.revalidation?.bySlot[String(slot)] ??
                          0) > 0
                    )
                      ? ['affected']
                      : []),
                    ...(!selection.count ? ['selected'] : []),
                    ...(!metadata.count ? ['all'] : []),
                  ]}
                  onAction={(key) =>
                    prepareChecks(key as 'all' | 'selected' | 'affected')
                  }
                >
                  <DropdownItem key="affected">
                    {t('qc.local.run_affected', {
                      count: workspaceState?.revalidation?.observations ?? 0,
                    })}
                  </DropdownItem>
                  <DropdownItem key="selected">
                    {t('qc.local.run_selected', { count: selection.count })}
                  </DropdownItem>
                  <DropdownItem key="all">{t('qc.local.run_all')}</DropdownItem>
                </DropdownMenu>
              </Dropdown>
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

          {/* Chart card; the quality summary has its own below. */}
          <div className="overflow-hidden rounded-lg border border-default-200 bg-content1">
            <div
              // Hiding the table gives its room to the chart; hidden, the
              // chart stays mounted so zoom and selection survive.
              className={`min-h-[200px] overflow-hidden ${showChart ? '' : 'hidden'}`}
              style={{
                height: showTable
                  ? `calc((100dvh - ${SPLIT_OVERHEAD}px) * 0.6)`
                  : // Same total as chart + table, without the table's pagination.
                    `calc(100dvh - ${SPLIT_OVERHEAD - 40}px)`,
              }}
            >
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
                property={stream?.property}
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
          </div>
          {/* Step 4 hides the Quality control bar, which holds it otherwise. */}
          {step === 4 && <SplitHandle view={split} onView={setSplit} />}
          {/* Its own card: the summary filters the table too, not only the chart. */}
          <div className="grid items-center gap-x-6 gap-y-1 rounded-lg border border-default-200 bg-content1 px-1 lg:grid-cols-2">
            <QualityOverview
              overview={overview}
              onSelect={selectCategory}
              disabled={busy}
            />
            {encoded && (
              <QualityOverview
                human
                overview={overview}
                onSelect={selectCategory}
                disabled={busy}
              />
            )}
          </div>
          <section className="space-y-1.5">
            <div
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 text-xs"
              role="group"
              aria-label={t('qc.local.observation_selection')}
            >
              <div className="flex flex-wrap items-center gap-1">
                {[
                  // The selection chip last, after the quality filters.
                  ...observationFilters.filter((name) => name !== 'selected'),
                  'selected' as const,
                ]
                  .filter(
                    (name) =>
                      name === 'all' ||
                      name === activeFilter ||
                      (workspaceState?.counts[name] ?? 0) > 0
                  )
                  .map((name) => (
                    <span
                      key={name}
                      className={`inline-flex h-7 items-center rounded-full border transition-colors ${activeFilter === name ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-default-200 text-default-600'}`}
                    >
                      <button
                        type="button"
                        aria-pressed={activeFilter === name}
                        disabled={busy}
                        className={`inline-flex h-full items-center gap-1.5 rounded-full px-2.5 disabled:opacity-50 ${activeFilter === name ? '' : 'enabled:hover:bg-default-100'}`}
                        onClick={() => applyFilter(name)}
                      >
                        {t(filterLabelKey(name))}
                        <span className="tabular-nums text-default-500">
                          {(workspaceState?.counts[name] ?? 0).toLocaleString()}
                        </span>
                      </button>
                      {/* The selection chip also clears it (no separate counter). */}
                      {name === 'selected' && !!selection.count && (
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={t('qc.clear_selection')}
                          title={t('qc.clear_selection')}
                          className="-ml-1.5 mr-1 flex size-5 items-center justify-center rounded-full hover:bg-primary/20 disabled:opacity-50"
                          onClick={() => {
                            setBrushSelection(false)
                            clearSelection()
                          }}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      )}
                    </span>
                  ))}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-1">
                {/* The selection by interval, inside the loaded period; Reset clears it. */}
                <PeriodPicker
                  // The picker shows the actual selection, however it was made.
                  trigger={
                    selection.interval
                      ? `${clock(selection.interval[0])} → ${clock(selection.interval[1])}`
                      : `${t('qc.local.select_interval_short')}`
                  }
                  start={selection.interval?.[0] ?? loadedRange?.start ?? start}
                  end={selection.interval?.[1] ?? loadedRange?.end ?? end}
                  min={loadedRange?.start}
                  max={loadedRange?.end}
                  utcOffset={utcOffset}
                  quickRange=""
                  disabled={busy || step === 4}
                  onOffsetChange={setUtcOffset}
                  onChange={selectInterval}
                  onQuickRange={(_, nextStart, nextEnd) =>
                    selectInterval(nextStart, nextEnd)
                  }
                  onReset={() => {
                    setBrushSelection(false)
                    clearSelection()
                  }}
                />
                {step === 3 && (
                  <Select
                    {...selectProps}
                    aria-label={t('qc.local.select_by')}
                    autoComplete="off"
                    className="w-52 max-w-[65vw]"
                    placeholder={t('qc.local.select_by')}
                    // An action, not a value: the list resets after each pick.
                    selectedKeys={[]}
                    isDisabled={busy}
                    onChange={(event) => {
                      const category = event.target.value
                      if (!category || busyRef.current) return
                      invalidateViews()
                      setBrushSelection(false)
                      request('select', { category, ...viewportRange.current })
                    }}
                  >
                    {selectionConditions.map((category) => (
                      <SelectItem key={category}>
                        {t(`qc.local.selection_condition.${category}`)}
                      </SelectItem>
                    ))}
                  </Select>
                )}
              </div>
            </div>
            {showTable && (
              <div className={styles.table}>
                <QcTable
                  compact
                  maxHeight={`calc((100dvh - ${SPLIT_OVERHEAD}px) * ${showChart ? 0.4 : 1})`}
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
      {/* Step 1 keeps its actions in the card. */}
      <footer
        ref={footerRef}
        hidden={step === 1}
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
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="bordered"
              isDisabled={!!uploadStatus?.locked && !busy}
              onPress={closeWorkspace}
            >
              {t(busy ? 'general.cancel' : 'qc.local.close')}
            </Button>
            {step > 1 && step < 5 && (
              <Button
                size="sm"
                color="primary"
                isDisabled={
                  busy || rangeChanged || (step === 4 && !!correctionPreview)
                }
                onPress={() => goToStep(step + 1)}
              >
                {/* The next step's name, as in the stepper above. */}
                {t(`qc.workflow.steps.${STEPS[step]}`)}
              </Button>
            )}
          </div>
        </div>
      </footer>
    </main>
  )
}

/** A floating message card, in the app's popover style. */
function Note({
  tone,
  onClose,
  children,
}: {
  tone: 'danger' | 'warning' | 'primary'
  onClose?: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="pointer-events-auto flex items-start gap-2 rounded-[10px] border border-default-200 bg-content1 px-3 py-2 text-xs text-default-700 shadow-[0_6px_20px_rgba(15,23,42,0.10)]">
      <span
        aria-hidden
        className={`mt-1 size-2 shrink-0 rounded-full ${tone === 'danger' ? 'bg-danger' : tone === 'warning' ? 'bg-warning' : 'bg-primary'}`}
      />
      <div className="min-w-0 flex-1">{children}</div>
      {onClose && (
        <button
          type="button"
          aria-label={t('general.close')}
          className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-full text-default-500 hover:bg-default-100"
          onClick={onClose}
        >
          <span aria-hidden="true">×</span>
        </button>
      )}
    </div>
  )
}
