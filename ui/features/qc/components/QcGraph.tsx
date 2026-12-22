'use client'

import * as echarts from 'echarts'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { SELECTION_COLOR, brushToolStyle } from '../../../lib/chartSelection'
import {
  attachToolboxTooltip,
  hoverTooltipTool,
  resetZoomTool,
} from '../../../lib/chartToolbar'
import { plotTooltipPreference } from '../../../lib/plotTooltipPreference'
import { selectBrushRows } from '../../observations/lib/plotSelection'
import {
  VERDICT_COLORS,
  type Verdict,
  isMissing,
  maskVerdict,
  numericValue,
} from '../lib/bitmask'
import { changed, rowValue } from '../lib/model'
import { selectionZoom } from '../lib/selectionZoom'
import {
  chartTimeLabel,
  formatObservationTime,
  formatUtcOffset,
} from '../lib/timezone'
import type { Constraint, Drafts, QcRow } from '../lib/types'

export type QcGraphViewport = {
  extent: [number, number]
  qualityBuckets: [number, number, Partial<Record<Verdict, number>>][]
  originalQualityBuckets?: [number, number, Partial<Record<Verdict, number>>][]
  selectionVersion: number
  selectionCount?: number
  brushSelection?: boolean
  selectionExtent: [number, number] | null
  cadenceMs: number
  onChange: (start: number, end: number) => void
  onRangeSelect: (start: number, end: number, mode?: 'add' | 'remove') => void
}

const verdicts = Object.keys(VERDICT_COLORS) as Verdict[]
// Changing selection must not move the curves between progressive canvas
// layers. The editor bounds the data to 20,000 observations.
const markerRendering = { progressive: 0, progressiveThreshold: Infinity }
const GRID_LEFT = 80
// Theme primary, as in the observations chart (#rrggbb: alpha appended).
const PRIMARY = '#008374'
const GRID_RIGHT = 35
const CONNECTOR_SPACING_PX = 4
type Connector = [number, number | null, number | null]

// At most one change connector per few pixels: the rest are skipped evenly,
// so dense edits never merge into a solid block when zoomed out. The stride
// runs over all edits, so panning keeps the same lines.
function drawConnectors(
  chart: echarts.EChartsType,
  connectors: Connector[],
  drawn: { current: string }
) {
  const width = chart.getWidth() - GRID_LEFT - GRID_RIGHT
  const [from, to] = [GRID_LEFT, GRID_LEFT + width].map(
    (x) => chart.convertFromPixel({ xAxisIndex: 0 }, x) as number
  )
  const visible = connectors.filter(([ts]) => ts >= from && ts <= to).length
  const stride = Math.max(
    1,
    Math.ceil(visible / (width / CONNECTOR_SPACING_PX))
  )
  const data = connectors
    .filter(([ts], index) => index % stride === 0 && ts >= from && ts <= to)
    .flatMap(([ts, original, draft]) => [
      [ts, original],
      [ts, draft],
      [ts, null],
    ])
  // Zooming to a selection must not resubmit an unchanged series.
  const signature = JSON.stringify(data)
  if (signature === drawn.current) return
  drawn.current = signature
  chart.setOption({ series: [{ id: 'qc-change-connectors', data }] })
}

export default function QcGraph({
  rows,
  drafts,
  checkCount,
  constraints,
  serviceMode = false,
  selected,
  onSelect,
  selectionModifiers = false,
  encoded,
  originalEncoded,
  utcOffset,
  preview,
  previewRuns,
  unit,
  property,
  editing = false,
  viewport,
}: {
  rows: QcRow[]
  viewport?: QcGraphViewport
  drafts: Drafts
  checkCount: number
  constraints?: Constraint[]
  serviceMode?: boolean
  selected: string[]
  onSelect: (keys: string[], mode?: 'range' | 'toggle') => void
  selectionModifiers?: boolean
  encoded: boolean
  originalEncoded: boolean
  utcOffset: number
  preview?: Record<string, number | null>
  previewRuns?: Record<string, number>
  unit?: string
  property?: string
  /** Correction step: tooltips open on click only, never on hover. */
  editing?: boolean
}) {
  const { t } = useTranslation()
  const node = useRef<HTMLDivElement>(null)
  const hoverTooltips = useSyncExternalStore(
    plotTooltipPreference.subscribe,
    plotTooltipPreference.getSnapshot,
    plotTooltipPreference.getServerSnapshot
  )
  const hoverTooltipsRef = useRef(hoverTooltips)
  useEffect(() => {
    hoverTooltipsRef.current = hoverTooltips
  }, [hoverTooltips])
  const chartRef = useRef<echarts.EChartsType | null>(null)
  // Series hidden from the chip legend; survives option rebuilds.
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const zoomRef = useRef<{ series: string; selection: string } | null>(null)
  const onSelectRef = useRef(onSelect)
  const modifiersEnabled = useRef(selectionModifiers)
  const brushMode = useRef<'add' | 'remove' | undefined>(undefined)
  const rowRef = useRef(rows)
  const brushSelectionRef = useRef<string[] | null>(null)
  const connectorsRef = useRef<Connector[]>([])
  const drawnConnectorsRef = useRef('')
  const viewportRef = useRef(viewport)
  function resetZoom() {
    // No target index: reset every zoom controller, including the ones added
    // internally by the box-zoom tool. Keep the selected observations intact.
    chartRef.current?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
  }
  useEffect(() => {
    viewportRef.current = viewport
    onSelectRef.current = onSelect
    modifiersEnabled.current = selectionModifiers
    rowRef.current = rows
  }, [onSelect, rows, viewport, selectionModifiers])

  useEffect(() => {
    if (!node.current) return
    const chart = echarts.init(node.current)
    chartRef.current = chart
    const detachTooltip = attachToolboxTooltip(chart)
    zoomRef.current = null
    const resize = new ResizeObserver(() => {
      chart.resize()
      drawConnectors(chart, connectorsRef.current, drawnConnectorsRef)
    })
    resize.observe(node.current)
    chart.on('datazoom', () => {
      drawConnectors(chart, connectorsRef.current, drawnConnectorsRef)
      const view = viewportRef.current
      if (!view) return
      const zoom = (
        chart.getOption().dataZoom as {
          startValue?: number
          endValue?: number
          start?: number
          end?: number
        }[]
      )[0]
      view.onChange(
        zoom.startValue ??
          view.extent[0] +
            ((view.extent[1] - view.extent[0]) * (zoom.start ?? 0)) / 100,
        zoom.endValue ??
          view.extent[0] +
            ((view.extent[1] - view.extent[0]) * (zoom.end ?? 100)) / 100
      )
    })
    chart.on('click', (params) => {
      const data = params.data as unknown as [number, number, string]
      if (!Array.isArray(data) || typeof data[2] !== 'string') return
      const event = params.event?.event as MouseEvent | undefined
      const mode = modifiersEnabled.current
        ? event?.ctrlKey || event?.metaKey
          ? 'toggle'
          : event?.shiftKey
            ? 'range'
            : undefined
        : undefined
      onSelectRef.current([data[2]], mode)
    })
    chart.on('brush', (event: unknown) => {
      // The toolbox clear action emits `brush`, not `brushEnd`. Ignore the
      // programmatic brush resets used to update point/table selections.
      if ((event as { command?: string }).command === 'clear') {
        chart.dispatchAction({
          type: 'takeGlobalCursor',
          key: 'brush',
          brushOption: { brushType: false },
        })
        onSelectRef.current([])
      }
    })
    chart.on('brushEnd', (event: unknown) => {
      const mode = modifiersEnabled.current ? brushMode.current : undefined
      brushMode.current = undefined
      const range = (event as { areas?: { coordRange?: number[] }[] })
        .areas?.[0]?.coordRange
      if (viewportRef.current && range?.length === 2) {
        viewportRef.current.onRangeSelect(
          Math.min(...range),
          Math.max(...range),
          mode
        )
        return
      }
      const keys = selectBrushRows(chart, event, rowRef.current)
      brushSelectionRef.current = keys
      onSelectRef.current(keys)
    })
    return () => {
      resize.disconnect()
      detachTooltip()
      chart.dispose()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const point = (
      row: QcRow,
      draft: boolean
    ): [number, number | null, string] => {
      const raw = draft ? rowValue(row, drafts).result : row.result
      return [row.ts, isMissing(raw) ? null : numericValue(raw), row.key]
    }
    const editedRows = rows.filter(
      (row) => drafts[row.key] && changed(row, drafts[row.key])
    )
    connectorsRef.current = editedRows.map((row) => [
      row.ts,
      point(row, false)[1],
      point(row, true)[1],
    ])
    const gaps = rows
      .slice(1)
      .map((row, i) => row.ts - rows[i].ts)
      .filter((gap) => gap > 0)
      .sort((a, b) => a - b)
    const half = (gaps[Math.floor(gaps.length / 2)] ?? 60000) / 2
    // Both grids need the same full extent before percentages can represent
    // the same time window. Quality runs extend half a sample past each end.
    const singlePad =
      viewport && viewport.extent[0] === viewport.extent[1]
        ? Math.max(viewport.cadenceMs / 2, 1)
        : 0
    const timeExtent = {
      min: viewport
        ? viewport.extent[0] - singlePad
        : rows.length
          ? rows[0].ts - half
          : undefined,
      max: viewport
        ? viewport.extent[1] + singlePad
        : rows.length
          ? rows[rows.length - 1].ts + half
          : undefined,
    }
    const lanes: number[][] = []
    if (encoded && !viewport)
      for (const lane of [0, 1]) {
        let open: number[] | null = null
        for (const row of rows) {
          const draft = rowValue(row, drafts)
          const verdict =
            !lane && !originalEncoded
              ? 'unknown'
              : maskVerdict(
                  lane ? draft.resultQuality : row.resultQuality,
                  checkCount,
                  lane ? draft.staleSlots : []
                )
          const category = verdicts.indexOf(verdict)
          if (open && open[3] === category && row.ts - half <= open[1] + half)
            open[1] = row.ts + half
          else {
            if (open) lanes.push(open)
            open = [row.ts - half, row.ts + half, lane, category]
          }
        }
        if (open) lanes.push(open)
      }
    if (viewport) {
      // Retain rare failures independently of numerical M4 extrema.
      const priority: Verdict[] = [
        'rejected',
        'failed',
        'stale',
        'unknown',
        'partial',
        'missing',
        'accepted',
        'pass',
        'none',
      ]
      for (const lane of [0, 1]) {
        const buckets =
          lane === 0
            ? (viewport.originalQualityBuckets ?? viewport.qualityBuckets)
            : viewport.qualityBuckets
        for (const [start, end, counts] of buckets) {
          const verdict =
            priority.find((key) => (counts[key] ?? 0) > 0) ?? 'none'
          lanes.push([start, end, lane, verdicts.indexOf(verdict)])
        }
      }
    }

    const quality: echarts.CustomSeriesOption = {
      id: 'qc-quality',
      type: 'custom',
      zlevel: 0,
      name: 'Quality',
      xAxisIndex: 1,
      yAxisIndex: 1,
      silent: true,
      clip: true,
      data: lanes,
      encode: { x: [0, 1], y: 2 },
      renderItem: (params, api) => {
        const start = api.coord([api.value(0), api.value(2)])
        const end = api.coord([api.value(1), api.value(2)])
        const coord = params.coordSys as unknown as {
          x: number
          y: number
          width: number
          height: number
        }
        const shape = echarts.graphic.clipRectByRect(
          {
            x: start[0],
            y: start[1] - 5,
            width: Math.max(end[0] - start[0], 1),
            height: 10,
          },
          coord
        )
        return shape
          ? {
              type: 'rect',
              shape,
              style: { fill: VERDICT_COLORS[verdicts[Number(api.value(3))]] },
            }
          : null
      },
    }
    const proposed = rows.map(
      (row) => !!preview && Object.hasOwn(preview, row.key)
    )
    const proposedEdges = new Set(
      rows
        .filter((_, i) => proposed[i] && (!proposed[i - 1] || !proposed[i + 1]))
        .map((row) => row.key)
    )
    const proposedData = rows.flatMap((row, i) => {
      const current = previewRuns?.[row.key]
      const previous = i > 0 ? previewRuns?.[rows[i - 1].key] : undefined
      const point = [row.ts, preview?.[row.key] ?? null, row.key]
      // The uncorrected row separating two runs may have been dropped by downsampling.
      if (
        current !== undefined &&
        previous !== undefined &&
        current !== previous
      )
        return [[row.ts, null, null], point]
      return [point]
    })
    const option: echarts.EChartsOption = {
      animation: false,
      // Keep hover highlights on the same canvas as their current geometry,
      // including when a selection changes the zoomed time/value extents.
      hoverLayerThreshold: Infinity,
      useUTC: true,
      // Same look as the observations chart: theme axis lines, faint grid,
      // icon titles below the toolbox, rounded tooltip.
      legend: {
        // Drawn as chips above the chart. Rebuilds merge into it (only series
        // are replaced), so hidden series stay hidden.
        show: false,
        data: [
          t('qc.original'),
          t('qc.draft'),
          t('qc.edited'),
          ...(preview && Object.keys(preview).length
            ? [t('qc.workflow.proposed')]
            : []),
        ],
      },
      grid: [
        {
          left: GRID_LEFT,
          right: GRID_RIGHT,
          top: 40, // Below the toolbox row, clear of the data.
          bottom: encoded || viewport ? 80 : 25,
        },
        { left: GRID_LEFT, right: GRID_RIGHT, height: 36, bottom: 27 },
      ],
      toolbox: {
        right: 12,
        top: 0,
        // Titles as the app's hover chip (attachToolboxTooltip).
        showTitle: false,
        emphasis: { iconStyle: { borderColor: PRIMARY } },
        feature: {
          myResetZoom: resetZoomTool(t('qc.zoom_reset'), resetZoom),
          myHoverTooltips: {
            ...hoverTooltipTool(
              hoverTooltipsRef.current,
              t('observations.show_on_hover'),
              () =>
                plotTooltipPreference.set(!plotTooltipPreference.getSnapshot())
            ),
            show: !editing,
          },
          brush: {
            ...brushToolStyle(),
            type: ['lineX', 'clear'],
            title: {
              lineX: t(
                selectionModifiers
                  ? 'qc.local.selection_brush_help'
                  : 'observations.select_range'
              ),
              clear: t('qc.clear_selection'),
            },
          },
          dataZoom: {
            xAxisIndex: [0, 1],
            yAxisIndex: 'none',
            filterMode: 'weakFilter',
            title: { zoom: t('qc.zoom_region'), back: t('qc.zoom_previous') },
          },
        },
      },
      brush: {
        xAxisIndex: 0,
        brushMode: 'single',
        throttleType: 'debounce',
        throttleDelay: 120,
      },
      tooltip: {
        trigger: 'axis',
        triggerOn:
          !editing && hoverTooltipsRef.current ? 'mousemove|click' : 'click',
        renderMode: 'html',
        confine: true,
        transitionDuration: 0,
        // Content and card: LocalQcGraph.
        axisPointer: { type: 'line', lineStyle: { color: PRIMARY, width: 1 } },
      },
      xAxis: [
        {
          type: 'time',
          ...timeExtent,
          gridIndex: 0,
          axisLine: { lineStyle: { color: PRIMARY } },
          axisLabel: {
            hideOverlap: true,
            color: '#52525b',
            formatter: (value: number) =>
              chartTimeLabel(
                value,
                utcOffset,
                (rows.at(-1)?.ts ?? 0) - (rows[0]?.ts ?? 0) > 172800000
              ),
          },
          axisPointer: {
            label: {
              formatter: (params: { value: unknown }) => {
                const numeric = Number(params.value)
                const timestamp = Number.isFinite(numeric)
                  ? numeric
                  : Date.parse(String(params.value))
                return Number.isFinite(timestamp)
                  ? formatObservationTime(
                      new Date(timestamp).toISOString(),
                      utcOffset
                    )
                  : ''
              },
            },
          },
        },
        { type: 'time', ...timeExtent, gridIndex: 1, show: false },
      ],
      yAxis: [
        {
          type: 'value',
          scale: true,
          // As in the observations chart: "Property (unit)".
          name: property ? (unit ? `${property} (${unit})` : property) : unit,
          nameLocation: 'middle',
          nameGap: 42,
          axisLine: { show: true, lineStyle: { color: PRIMARY } },
          axisLabel: { color: '#52525b' },
          splitLine: { lineStyle: { color: `${PRIMARY}1f` } },
        },
        {
          type: 'category',
          gridIndex: 1,
          data: [t('qc.original'), t('qc.draft')],
          inverse: true,
          show: encoded || !!viewport,
          axisTick: { show: false },
          axisLine: { show: false },
        },
      ],
      dataZoom: [
        {
          id: 'qc-zoom-inside',
          type: 'inside',
          xAxisIndex: [0, 1],
          filterMode: 'weakFilter',
        },
      ],
      series: [
        {
          id: 'qc-original',
          name: t('qc.original'),
          type: 'line',
          data: rows.map((row) => point(row, false)),
          showSymbol: false,
          connectNulls: false,
          itemStyle: { color: '#94a3b8' },
          lineStyle: { width: 1 },
        },
        {
          id: 'qc-draft',
          name: t('qc.draft'),
          type: 'line',
          data: rows.map((row) => point(row, true)),
          showSymbol: rows.length < 200,
          symbolSize: 4,
          connectNulls: false,
          itemStyle: { color: PRIMARY },
          lineStyle: { width: 1.5 },
        },
        {
          id: 'qc-selection-targets',
          name: 'Selection',
          type: 'scatter',
          ...markerRendering,
          data: rows.map((row) => point(row, true)),
          symbolSize: 7,
          itemStyle: { opacity: 0 },
          emphasis: { disabled: true },
          tooltip: { show: false },
        },
        {
          id: 'qc-change-connectors',
          name: 'Changes',
          type: 'line',
          data: [],
          showSymbol: false,
          silent: true,
          lineStyle: { color: '#eb6834', type: 'dotted', width: 1 },
          tooltip: { show: false },
        },
        {
          id: 'qc-edited',
          name: t('qc.edited'),
          type: 'scatter',
          ...markerRendering,
          data: editedRows.map((row) => point(row, true)),
          symbolSize: 8,
          itemStyle: { color: '#eb6834' },
        },
        {
          id: 'qc-selected',
          name: 'Selected',
          type: 'scatter',
          ...markerRendering,
          data: [],
          symbolSize: 11,
          itemStyle: {
            color: SELECTION_COLOR,
            borderColor: '#ffffff',
            borderWidth: 1.5,
          },
        },
        {
          id: 'qc-proposed',
          name: t('qc.workflow.proposed'),
          type: 'line',
          data: proposedData,
          showSymbol: true,
          // Mark sampled drift targets, and only the run edges for other previews.
          symbol: (value: unknown[]) =>
            (
              previewRuns
                ? Object.hasOwn(previewRuns, String(value[2]))
                : proposedEdges.has(String(value[2]))
            )
              ? 'circle'
              : 'none',
          symbolSize: previewRuns ? 5 : 9,
          connectNulls: false,
          silent: true,
          lineStyle: { type: [2, 2], width: 1.2, color: '#000' },
          itemStyle: { color: '#000', borderColor: '#fff', borderWidth: 2 },
        },
        quality,
      ],
    }
    // Selection changes update only markers in the effect below. Keep the
    // observation curves and zoom controllers intact while choosing rows.
    chart.setOption(option, { replaceMerge: ['series'] })
    drawnConnectorsRef.current = '[]'
    drawConnectors(chart, connectorsRef.current, drawnConnectorsRef)
  }, [
    rows,
    drafts,
    checkCount,
    constraints,
    serviceMode,
    encoded,
    originalEncoded,
    utcOffset,
    preview,
    previewRuns,
    selectionModifiers,
    unit,
    property,
    editing,
    viewport,
    t,
  ])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    if (!(viewport?.selectionCount ?? selected.length))
      chart.dispatchAction({
        type: 'takeGlobalCursor',
        key: 'brush',
        brushOption: { brushType: false },
      })
    const keys = new Set(selected)
    const selectedRows = rows.filter((row) => keys.has(row.key))
    const series = JSON.stringify(rows.map((row) => [row.key, row.ts]))
    const selection = viewport
      ? String(viewport.selectionVersion)
      : JSON.stringify([...selected].sort())
    const focusSelection =
      (!viewport && zoomRef.current?.series !== series) ||
      zoomRef.current?.selection !== selection
    // A completed drag owns its cover until another selection replaces it.
    // Table selections must not inherit that range or its brush visual effects.
    if (
      (focusSelection || (selectionModifiers && viewport)) &&
      (viewport
        ? !viewport.brushSelection
        : selected !== brushSelectionRef.current)
    )
      chart.dispatchAction({ type: 'brush', areas: [] }, { silent: true })
    chart.setOption({
      series: [
        {
          id: 'qc-selected',
          data: selectedRows.map((row) => {
            const raw = rowValue(row, drafts).result
            return [row.ts, isMissing(raw) ? null : numericValue(raw), row.key]
          }),
        },
        {
          id: 'qc-draft',
          markLine: {
            symbol: 'none',
            label: { show: false },
            data:
              (viewport?.selectionCount ?? selectedRows.length) === 1 &&
              selectedRows.length
                ? [{ xAxis: selectedRows[0].ts }]
                : [],
            lineStyle: { color: SELECTION_COLOR },
          },
        },
      ],
    })
    if (focusSelection) {
      const extent = viewport?.selectionExtent
      const padding = extent
        ? Math.max(viewport!.cadenceMs * 2, (extent[1] - extent[0]) * 0.1)
        : 0
      const range = viewport
        ? extent && viewport.extent[0] < viewport.extent[1]
          ? {
              startValue: Math.max(viewport.extent[0], extent[0] - padding),
              endValue: Math.min(viewport.extent[1], extent[1] + padding),
            }
          : null
        : selectionZoom(rows, selected)
      chart.dispatchAction({
        type: 'dataZoom',
        ...(range ?? { start: 0, end: 100 }),
      })
      zoomRef.current = { series, selection }
    }
  }, [
    rows,
    drafts,
    checkCount,
    selected,
    encoded,
    originalEncoded,
    utcOffset,
    preview,
    selectionModifiers,
    unit,
    viewport,
    t,
  ])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    chart.setOption({
      tooltip: {
        triggerOn: !editing && hoverTooltips ? 'mousemove|click' : 'click',
      },
      toolbox: {
        feature: {
          myHoverTooltips: {
            ...hoverTooltipTool(
              hoverTooltips,
              t('observations.show_on_hover'),
              () =>
                plotTooltipPreference.set(!plotTooltipPreference.getSnapshot())
            ),
            show: !editing,
          },
        },
      },
    })
    chart.dispatchAction({ type: 'hideTip' })
  }, [hoverTooltips, editing, t])

  return (
    <div className="flex h-full w-full flex-col">
      <ul className="flex flex-wrap items-center justify-center gap-1.5 px-3 pt-2">
        {[
          { name: t('qc.original'), color: '#94a3b8', mark: 'line' },
          { name: t('qc.draft'), color: PRIMARY, mark: 'line' },
          { name: t('qc.edited'), color: '#eb6834', mark: 'dot' },
          ...(preview && Object.keys(preview).length
            ? [{ name: t('qc.workflow.proposed'), color: '#000', mark: 'line' }]
            : []),
        ].map(({ name, color, mark }) => {
          const on = !hidden.has(name)
          return (
            <li key={name}>
              <button
                type="button"
                aria-pressed={on}
                className={`flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] leading-none ${on ? 'border-default-200 bg-content1 text-default-700' : 'border-dashed border-default-300 text-default-400'}`}
                onClick={() => {
                  const next = new Set(hidden)
                  if (on) next.add(name)
                  else next.delete(name)
                  setHidden(next)
                  chartRef.current?.dispatchAction({
                    type: 'legendToggleSelect',
                    name,
                  })
                }}
              >
                <span
                  aria-hidden
                  className={
                    mark === 'dot' ? 'size-2 rounded-full' : 'w-3.5 border-t-2'
                  }
                  style={
                    mark === 'dot'
                      ? { background: on ? color : '#d4d4d8' }
                      : { borderColor: on ? color : '#d4d4d8' }
                  }
                />
                {name}
              </button>
            </li>
          )
        })}
      </ul>
      <div
        ref={node}
        data-utc-offset={formatUtcOffset(utcOffset)}
        onPointerDownCapture={(event) => {
          brushMode.current =
            event.ctrlKey || event.metaKey
              ? 'remove'
              : event.shiftKey
                ? 'add'
                : undefined
        }}
        className="min-h-[230px] w-full flex-1"
        aria-label={t('qc.graph_label')}
      />
    </div>
  )
}
