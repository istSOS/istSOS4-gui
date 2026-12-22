'use client'

import type { SeriesResolution } from '@/features/home/hooks/useChartState'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronDownIcon } from '@/components/icons'

import {
  type AggregateFunction,
  type ChartResolution,
  aggregateFunctions,
  aggregateIntervals,
} from '../lib/aggregateResolution'

// Same look as the Datastream picker (HeroUI bordered).
export const filterControl =
  'h-8 w-full min-w-0 rounded-small border-medium border-default-200 bg-content1 px-2 text-small text-default-500 outline-none transition-colors hover:border-default-400 focus-visible:border-default-foreground disabled:opacity-50'

/** Raw observations or aggregates of the aggregation service, for the chart. */
export default function ChartResolutionControls({
  value,
  series,
  disabled,
  snapshot,
  onChange,
}: {
  value: ChartResolution
  series: SeriesResolution[]
  disabled?: boolean
  // Aggregates are not versioned: a snapshot always shows raw observations.
  snapshot?: boolean
  onChange: (next: ChartResolution) => void
}) {
  const { t } = useTranslation()
  const interval = (raw: string | null) =>
    t(`observations.resolution.intervals.${raw ?? 'raw'}`)
  const notes = series.flatMap((item) =>
    item.status === 'notConfigured'
      ? [t('observations.resolution.not_configured', { name: item.name })]
      : item.status === 'interval'
        ? [
            t('observations.resolution.interval_skipped', {
              name: item.name,
              interval: interval(item.interval),
            }),
          ]
        : value.interval === 'auto'
          ? [
              t('observations.resolution.auto_used', {
                name: item.name,
                interval: interval(item.interval),
              }),
            ]
          : []
  )
  return (
    // `contents`: the controls join the chart's filter row.
    <div className="contents">
      <label className="flex min-w-0 flex-col gap-1 text-xs text-default-600">
        {t('observations.resolution.label')}
        <select
          className={filterControl}
          value={snapshot ? 'raw' : value.interval}
          disabled={disabled || snapshot}
          title={snapshot ? t('observations.resolution.snapshot') : undefined}
          onChange={(event) =>
            onChange({
              ...value,
              interval: event.target.value as ChartResolution['interval'],
            })
          }
        >
          {(['raw', 'auto', ...aggregateIntervals] as const).map((item) => (
            <option key={item} value={item}>
              {interval(item)}
            </option>
          ))}
        </select>
      </label>
      {!snapshot && value.interval !== 'raw' && (
        <StatisticsSelect
          value={value.funcs}
          disabled={disabled}
          onChange={(funcs) => onChange({ ...value, funcs })}
        />
      )}
      {!snapshot && !disabled && notes.length > 0 && (
        <span className="col-span-full text-xs text-default-500" role="status">
          {notes.join(' · ')}
        </span>
      )}
    </div>
  )
}

/** Select-looking multi choice: a dropdown with ticks, like the Datastream picker. */
function StatisticsSelect({
  value,
  disabled,
  onChange,
}: {
  value: AggregateFunction[]
  disabled?: boolean
  onChange: (next: AggregateFunction[]) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const name = (func: AggregateFunction) =>
    t(`observations.resolution.functions.${func}`)
  return (
    <div
      ref={root}
      className="relative flex min-w-0 flex-col gap-1 text-xs text-default-600"
    >
      <span id="chart-statistics-label">
        {t('observations.resolution.function')}
      </span>
      <button
        type="button"
        aria-labelledby="chart-statistics-label"
        aria-expanded={open}
        disabled={disabled}
        className={`${filterControl} flex items-center gap-2 aria-expanded:border-default-foreground`}
        onClick={() => setOpen((open) => !open)}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {value.map(name).join(', ')}
        </span>
        <ChevronDownIcon size={14} className="shrink-0 text-default-500" />
      </button>
      {open && (
        <ul
          role="listbox"
          aria-multiselectable="true"
          aria-labelledby="chart-statistics-label"
          className="absolute left-0 top-full z-40 mt-1 w-full rounded-medium border border-default-200 bg-content1 p-1 shadow-large"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setOpen(false)
            }
          }}
        >
          {aggregateFunctions.map((item) => {
            const on = value.includes(item)
            return (
              <li key={item}>
                <button
                  type="button"
                  role="option"
                  aria-selected={on}
                  // The last statistic left stays: a chart needs one series.
                  disabled={on && value.length === 1}
                  className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-xs text-foreground hover:bg-default-100 hover:text-primary aria-selected:text-primary disabled:cursor-default"
                  onClick={() =>
                    onChange(
                      aggregateFunctions.filter((func) =>
                        func === item ? !on : value.includes(func)
                      )
                    )
                  }
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className={`h-4 w-4 shrink-0 ${on ? '' : 'invisible'}`}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                  {name(item)}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
