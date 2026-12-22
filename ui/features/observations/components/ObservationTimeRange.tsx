'use client'

import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import PeriodPicker from '@/components/date-time/PeriodPicker'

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
  // Key of the quick range in use, '' when the dates were set by hand.
  const [quickRange, setQuickRange] = useState('')
  return (
    <div className="col-span-full flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <PeriodPicker
          start={start ?? ''}
          end={end ?? ''}
          utcOffset={utcOffset}
          quickRange={quickRange}
          disabled={!!loading}
          onChange={(nextStart, nextEnd) => {
            setQuickRange('')
            onApply?.(nextStart, nextEnd)
          }}
          onQuickRange={(key, nextStart, nextEnd) => {
            setQuickRange(key)
            onApply?.(nextStart, nextEnd)
          }}
          onOffsetChange={onOffsetChange}
        />
      </div>
      <button
        type="button"
        disabled={loading}
        className="h-8 whitespace-nowrap rounded-small px-3 text-xs text-primary hover:bg-default-100 disabled:opacity-40"
        title={t('observations.reset_range')}
        onClick={() => {
          setQuickRange('')
          onReset?.()
        }}
      >
        {t('general.reset')}
      </button>
      {trailingAction && (
        <span className="ml-auto flex items-center pl-2">{trailingAction}</span>
      )}
    </div>
  )
}
