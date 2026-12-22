'use client'

import QcGraph from '@/features/qc/components/QcGraph'
import {
  VERDICT_COLORS,
  isMissing,
  numericValue,
} from '@/features/qc/lib/bitmask'
import * as echarts from 'echarts'
import { type ComponentProps, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { REFERENCE_COLORS, type ReferenceSeries } from '../lib/references'
import { observationTooltip, tooltipPosition } from '../lib/tooltip'

/** Apply Local presentation through ECharts without changing the original editor. */
type Props = ComponentProps<typeof QcGraph> & {
  reviewBuckets?: [number, number, Record<string, number>][]
  references?: ReferenceSeries[]
  onReferenceVisibility?: (slot: string, visible: boolean) => void
  navigation?: { range: [number, number]; version: number } | null
  previewTokens?: Record<string, string>
  focusedKey?: string | null
}
const EMPTY_REFERENCES: ReferenceSeries[] = []
const REVIEW_VERDICTS = [
  'none',
  'accepted',
  'rejected',
  'partial',
  'unknown',
] as const

export default function LocalQcGraph({
  navigation,
  reviewBuckets,
  references = EMPTY_REFERENCES,
  onReferenceVisibility,
  focusedKey,
  previewTokens,
  ...props
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const { t } = useTranslation()
  useEffect(() => {
    const node =
      container.current?.querySelector<HTMLElement>('[data-utc-offset]')
    const chart = node && echarts.getInstanceByDom(node)
    if (!chart) return
    const rows = new Map(props.rows.map((row) => [row.key, row]))
    const focused = props.rows.find((row) => row.key === focusedKey)
    const focusDraft = focused && props.drafts[focused.key]
    const reviewData = (reviewBuckets ?? []).map(([start, end, counts]) => {
      const labels = Object.keys(counts).filter((key) => counts[key] > 0)
      const verdict = counts.rejected
        ? 'rejected'
        : labels.length > 1
          ? 'partial'
          : labels[0] === 'not_reviewed'
            ? 'none'
            : (labels[0] ?? 'unknown')
      return [
        start,
        end,
        2,
        REVIEW_VERDICTS.indexOf(verdict as (typeof REVIEW_VERDICTS)[number]),
      ]
    })
    const humanBand: echarts.CustomSeriesOption = {
      id: 'local-human-review',
      name: t('qc.human_review'),
      type: 'custom',
      xAxisIndex: 1,
      yAxisIndex: 1,
      silent: true,
      clip: true,
      data: props.encoded ? reviewData : [],
      encode: { x: [0, 1], y: 2 },
      renderItem: (params, api) => {
        const a = api.coord([api.value(0), api.value(2)]),
          b = api.coord([api.value(1), api.value(2)])
        const coord = params.coordSys as unknown as {
          x: number
          y: number
          width: number
          height: number
        }
        const shape = echarts.graphic.clipRectByRect(
          { x: a[0], y: a[1] - 5, width: Math.max(1, b[0] - a[0]), height: 10 },
          coord
        )
        return shape
          ? {
              type: 'rect',
              shape,
              style: {
                fill:
                  VERDICT_COLORS[REVIEW_VERDICTS[Number(api.value(3))]] ??
                  VERDICT_COLORS.unknown,
              },
            }
          : null
      },
    }
    chart.setOption({
      grid:
        props.encoded && reviewBuckets
          ? [
              // Room for the time labels above the quality lanes.
              { top: 40, bottom: 100 },
              { height: 58, bottom: 9 },
            ]
          : [{ top: 40 }],
      ...(props.encoded && reviewBuckets
        ? {
            yAxis: [
              {},
              { data: [t('qc.original'), t('qc.draft'), t('qc.human_review')] },
            ],
          }
        : {}),
      legend: {
        data: [
          t('qc.original'),
          t('qc.draft'),
          t('qc.edited'),
          ...(props.preview && Object.keys(props.preview).length
            ? [t('qc.workflow.proposed')]
            : []),
          ...references.map(
            (ref) =>
              `${ref.slot === 'ref1' ? 'R1' : 'R2'} · ${ref.name} (${ref.unit})`
          ),
        ],
        selected: Object.fromEntries(
          references.map((ref) => [
            `${ref.slot === 'ref1' ? 'R1' : 'R2'} · ${ref.name} (${ref.unit})`,
            ref.visible !== false,
          ])
        ),
      },
      series: [
        humanBand,
        ...['ref1', 'ref2'].map((slot) => {
          const ref = references.find((item) => item.slot === slot)
          return {
            id: `local-reference-${slot}`,
            name: ref
              ? `${slot === 'ref1' ? 'R1' : 'R2'} · ${ref.name} (${ref.unit})`
              : slot,
            type: 'line',
            showSymbol: false,
            connectNulls: false,
            silent: true,
            lineStyle: { color: REFERENCE_COLORS[slot], width: 1.5 },
            itemStyle: { color: REFERENCE_COLORS[slot] },
            data: ref && ref.visible !== false ? ref.points : [],
            z: 4,
          }
        }),
        {
          id: 'local-focused',
          type: 'scatter',
          symbol: 'diamond',
          symbolSize: 14,
          itemStyle: { color: '#eb6834', borderColor: '#fff', borderWidth: 2 },
          data: focused
            ? [
                [
                  focused.ts,
                  isMissing(focusDraft?.result ?? focused.result)
                    ? null
                    : numericValue(focusDraft?.result ?? focused.result),
                  focused.key,
                ],
              ]
            : [],
          markLine: {
            silent: true,
            symbol: 'none',
            data: focused ? [{ xAxis: focused.ts }] : [],
            lineStyle: { color: '#eb6834', type: 'dashed' },
            label: { show: false },
          },
          z: 12,
        },
      ],
      tooltip: {
        confine: true,
        enterable: false,
        // Same card as the observations chart: white, hairline, soft shadow.
        backgroundColor: '#ffffff',
        borderColor: '#e4e4e7',
        borderWidth: 1,
        padding: [8, 10],
        textStyle: { fontSize: 12, color: '#11181c' },
        extraCssText:
          'max-width:320px;pointer-events:none;box-sizing:border-box;border-radius:10px;box-shadow:0 6px 20px rgba(15,23,42,0.10);',
        position: (
          point: number[],
          _params: unknown,
          _dom: unknown,
          _rect: unknown,
          size: { contentSize: number[]; viewSize: number[] }
        ) => {
          return tooltipPosition(point, size.contentSize, size.viewSize)
        },
        formatter: (params: unknown) => {
          const items = (Array.isArray(params) ? params : [params]) as {
            value?: unknown
            seriesId?: string
            seriesName?: string
          }[]
          const row = items
            .filter(
              (item) =>
                !item.seriesId?.startsWith('local-reference-') &&
                item.seriesId !== 'local-human-review'
            )
            .map((item) =>
              Array.isArray(item.value)
                ? rows.get(String(item.value[2]))
                : undefined
            )
            .find(Boolean)
          const primary = row
            ? observationTooltip(
                row,
                props.drafts,
                props.constraints ?? [],
                props.encoded,
                props.originalEncoded,
                !!props.serviceMode,
                props.utcOffset,
                props.unit,
                t,
                previewTokens?.[row.key]
              )
            : ''
          const escape = (value: unknown) =>
            String(value).replace(
              /[&<>"']/g,
              (ch) =>
                ({
                  '&': '&amp;',
                  '<': '&lt;',
                  '>': '&gt;',
                  '"': '&quot;',
                  "'": '&#39;',
                })[ch]!
            )
          const extra = items
            .filter(
              (item) =>
                item.seriesId?.startsWith('local-reference-') &&
                Array.isArray(item.value) &&
                item.value[1] != null
            )
            .map((item) => {
              const value = item.value as unknown[]
              return `<div>${escape(item.seriesName)}: ${escape(value[4] ?? value[1])}<br/>${escape(value[3] ?? '')}</div>`
            })
            .join('')
          return primary + extra
        },
      },
    })
  }, [
    focusedKey,
    reviewBuckets,
    references,
    props.preview,
    props.viewport,
    props.editing,
    props.checkCount,
    props.rows,
    props.drafts,
    props.constraints,
    props.encoded,
    props.originalEncoded,
    props.serviceMode,
    props.utcOffset,
    props.unit,
    previewTokens,
    t,
  ])
  useEffect(() => {
    const node =
      container.current?.querySelector<HTMLElement>('[data-utc-offset]')
    const chart = node && echarts.getInstanceByDom(node)
    if (!chart || !onReferenceVisibility) return
    const handler = (event: unknown) => {
      const selected = (event as { selected: Record<string, boolean> }).selected
      for (const ref of references) {
        const name = `${ref.slot === 'ref1' ? 'R1' : 'R2'} · ${ref.name} (${ref.unit})`
        if (name in selected && selected[name] !== (ref.visible !== false))
          onReferenceVisibility(ref.slot, selected[name])
      }
    }
    chart.on('legendselectchanged', handler)
    return () => {
      chart.off('legendselectchanged', handler)
    }
  }, [references, onReferenceVisibility])
  useEffect(() => {
    const node =
      container.current?.querySelector<HTMLElement>('[data-utc-offset]')
    const chart = node && echarts.getInstanceByDom(node)
    if (chart && navigation)
      chart.dispatchAction({
        type: 'dataZoom',
        startValue: navigation.range[0],
        endValue: navigation.range[1],
      })
  }, [navigation])
  return (
    <div ref={container} className="h-full w-full">
      <QcGraph {...props} />
    </div>
  )
}
