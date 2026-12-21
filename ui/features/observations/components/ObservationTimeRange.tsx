'use client'

import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import UtcDateRangeInputs from '@/components/date-time/UtcDateRangeInputs'

import { filterControl } from './ChartResolutionControls'

import { utcTimestamp } from '../../qc/lib/timezone'

export default function ObservationTimeRange({
  start,
  end,
  utcOffset,
  onOffsetChange,
  onApply,
  onReset,
  loading,
  trailingAction,
}: {
  start?: string | null
  end?: string | null
  utcOffset: number
  onOffsetChange: (minutes: number) => void
  onApply?: (start: string, end: string) => void
  onReset?: () => void
  trailingAction?: ReactNode
  loading?: boolean
}) {
  const { t } = useTranslation()
  const [loaded, setLoaded] = useState({ start, end })
  const [draft, setDraft] = useState({ start: start ?? '', end: end ?? '' })
  if (loaded.start !== start || loaded.end !== end) {
    setLoaded({ start, end })
    setDraft({ start: start ?? '', end: end ?? '' })
  }
  const isValid = (range: { start: string; end: string }) => {
    const from = utcTimestamp(range.start),
      to = utcTimestamp(range.end)
    return (
      !!range.start &&
      !!range.end &&
      Number.isFinite(from) &&
      Number.isFinite(to) &&
      from < to
    )
  }
  const valid = isValid(draft)
  // Edits apply by themselves once the range is valid; the pause lets a date
  // be typed field by field without a request per keystroke.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pending = useRef<(() => void) | null>(null)
  // Closing the Filters menu unmounts this: apply a pending edit, don't drop it.
  useEffect(
    () => () => {
      clearTimeout(timer.current ?? undefined)
      pending.current?.()
    },
    []
  )
  const change = (next: { start: string; end: string }) => {
    setDraft(next)
    clearTimeout(timer.current ?? undefined)
    pending.current = null
    if (!isValid(next)) return
    pending.current = () => {
      pending.current = null
      onApply?.(
        new Date(utcTimestamp(next.start)).toISOString(),
        new Date(utcTimestamp(next.end)).toISOString()
      )
    }
    timer.current = setTimeout(() => pending.current?.(), 700)
  }
  return (
    // `contents`: the inputs join the chart's filter row.
    <div className="contents">
      <UtcDateRangeInputs
        className="contents"
        controlClassName={filterControl}
        picker
        start={draft.start}
        end={draft.end}
        utcOffset={utcOffset}
        onOffsetChange={onOffsetChange}
        disabled={loading}
        actions={
          <>
            <button
              type="button"
              disabled={loading}
              className="h-8 whitespace-nowrap rounded-small px-3 text-xs text-primary hover:bg-default-100 disabled:opacity-40"
              title={t('observations.reset_range')}
              onClick={() => {
                clearTimeout(timer.current ?? undefined)
                pending.current = null
                onReset?.()
              }}
            >
              {t('general.reset')}
            </button>
            {trailingAction && (
              <span className="ml-auto flex items-center pl-2">
                {trailingAction}
              </span>
            )}
          </>
        }
        onStartChange={(start) => change({ ...draft, start })}
        onEndChange={(end) => change({ ...draft, end })}
      />
      {!!draft.start && !!draft.end && !valid && (
        <span role="alert" className="col-span-full text-danger">
          {t('observations.invalid_range')}
        </span>
      )}
    </div>
  )
}
