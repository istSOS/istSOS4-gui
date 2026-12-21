'use client'

import {
  UTC_OFFSETS,
  formatUtcOffset,
  fromOffsetInput,
  toOffsetInput,
} from '@/features/qc/lib/timezone'
import { DatePicker } from '@heroui/date-picker'
import { type CalendarDateTime, parseDateTime } from '@internationalized/date'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Canonical values stay UTC; the offset changes only the displayed clock times. */
export default function UtcDateRangeInputs({
  start,
  end,
  utcOffset,
  onStartChange,
  onEndChange,
  onOffsetChange,
  disabled = false,
  actions,
  className,
  picker = false,
  controlClassName = 'h-9 min-w-0 rounded border border-default-300 bg-content1 px-2 py-1.5 text-sm',
}: {
  start: string
  end: string
  utcOffset: number
  onStartChange: (utc: string) => void
  onEndChange: (utc: string) => void
  onOffsetChange: (minutes: number) => void
  actions?: ReactNode
  /** Replaces the default grid, e.g. `contents` to join a parent row. */
  className?: string
  disabled?: boolean
  controlClassName?: string
  /** HeroUI date picker (calendar, minute precision) instead of the native input. */
  picker?: boolean
}) {
  const { t } = useTranslation()
  const offset = formatUtcOffset(utcOffset)
  return (
    <div
      className={
        className ??
        (actions
          ? 'grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10.5rem_auto]'
          : 'grid gap-3 sm:grid-cols-3')
      }
    >
      {picker ? (
        <>
          <PickerField
            label={t('qc.from_offset', { offset })}
            utc={start}
            utcOffset={utcOffset}
            disabled={disabled}
            onChange={onStartChange}
          />
          <PickerField
            label={t('qc.to_offset', { offset })}
            utc={end}
            utcOffset={utcOffset}
            disabled={disabled}
            onChange={onEndChange}
          />
        </>
      ) : (
        <>
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            {t('qc.from_offset', { offset })}
            <input
              type="datetime-local"
              autoComplete="off"
              step="0.001"
              className={controlClassName}
              value={toOffsetInput(start, utcOffset)}
              disabled={disabled}
              onChange={(event) =>
                onStartChange(fromOffsetInput(event.target.value, utcOffset))
              }
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            {t('qc.to_offset', { offset })}
            <input
              type="datetime-local"
              autoComplete="off"
              step="0.001"
              className={controlClassName}
              value={toOffsetInput(end, utcOffset)}
              disabled={disabled}
              onChange={(event) =>
                onEndChange(fromOffsetInput(event.target.value, utcOffset))
              }
            />
          </label>
        </>
      )}
      <label
        className={`flex min-w-0 flex-col gap-1 ${picker ? 'text-xs text-default-600' : 'text-sm'}`}
      >
        {t('qc.utc_offset')}
        <select
          className={controlClassName}
          autoComplete="off"
          value={utcOffset}
          disabled={disabled}
          title={t('qc.fixed_offset_hint')}
          onChange={(event) => onOffsetChange(Number(event.target.value))}
        >
          {!UTC_OFFSETS.includes(utcOffset) && (
            <option value={utcOffset}>UTC{offset}</option>
          )}
          {UTC_OFFSETS.map((value) => (
            <option key={value} value={value}>
              UTC{formatUtcOffset(value)}
            </option>
          ))}
        </select>
      </label>
      {actions && (
        <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-1">
          {actions}
        </div>
      )}
    </div>
  )
}

/** Calendar picker on the offset's clock; minute precision. */
function PickerField({
  label,
  utc,
  utcOffset,
  disabled,
  onChange,
}: {
  label: string
  utc: string
  utcOffset: number
  disabled: boolean
  onChange: (utc: string) => void
}) {
  const local = toOffsetInput(utc, utcOffset)
  const value = local ? parseDateTime(local.slice(0, 16)) : null
  const commit = (next: CalendarDateTime) =>
    onChange(fromOffsetInput(next.toString(), utcOffset))
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs text-default-600">
      <span>{label}</span>
      <DatePicker
        aria-label={label}
        value={value as never}
        granularity="minute"
        hourCycle={24}
        hideTimeZone
        showMonthAndYearPickers
        variant="bordered"
        size="sm"
        isDisabled={disabled}
        classNames={{ inputWrapper: 'h-8 min-h-8', input: 'text-xs' }}
        onChange={(next) => next && commit(next as unknown as CalendarDateTime)}
        calendarProps={
          {
            onChange: (day: { year: number; month: number; day: number }) =>
              day &&
              value &&
              commit(
                value.set({ year: day.year, month: day.month, day: day.day })
              ),
          } as never
        }
      />
    </div>
  )
}
