'use client'

import { fieldClassNames } from '@/features/forms/components/wizard/primitives'
import {
  UTC_OFFSETS,
  formatUtcOffset,
  fromOffsetInput,
  toOffsetInput,
  utcTimestamp,
} from '@/features/qc/lib/timezone'
import { Button } from '@heroui/button'
import { RangeCalendar } from '@heroui/calendar'
import { DateInput } from '@heroui/date-input'
import { Input } from '@heroui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@heroui/popover'
import {
  type CalendarDate,
  type CalendarDateTime,
  parseDateTime,
} from '@internationalized/date'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronDownIcon } from '@/components/icons'

/** Quick ranges back from now; months follow the calendar. */
const QUICK: Array<{ key: string; hours?: number; months?: number }> = [
  { key: 'h6', hours: 6 },
  { key: 'day', hours: 24 },
  { key: 'week', hours: 168 },
  { key: 'month', months: 1 },
  { key: 'months3', months: 3 },
  { key: 'year', months: 12 },
]

/** The zone's offset at that instant, in minutes. */
function zoneOffset(zone: string, at: Date): number | null {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    timeZoneName: 'longOffset',
  })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value
  const match = name?.match(/GMT(?:([+-])(\d{2}):(\d{2}))?$/)
  if (!match) return null
  if (!match[1]) return 0
  const minutes = Number(match[2]) * 60 + Number(match[3])
  return match[1] === '-' ? -minutes : minutes
}

const toPicker = (utc: string, offset: number) => {
  const local = toOffsetInput(utc, offset)
  return local ? parseDateTime(local.slice(0, 16)) : null
}

/**
 * Grafana-like period field: absolute From/To applied together on the left,
 * quick ranges on the right, the UTC offset below. Values stay UTC.
 */
export default function PeriodPicker({
  start,
  end,
  utcOffset,
  quickRange,
  disabled,
  onChange,
  onQuickRange,
  onOffsetChange,
  trigger,
  min,
  max,
  onReset,
}: {
  start: string
  end: string
  utcOffset: number
  /** Key of the quick range in use, '' when the dates were set by hand. */
  quickRange: string
  disabled: boolean
  onChange: (start: string, end: string) => void
  onQuickRange: (key: string, start: string, end: string) => void
  onOffsetChange: (minutes: number) => void
  /** Text of a button-style trigger, for toolbars; no field label then. */
  trigger?: string
  /** Bounds (UTC): the period stays inside them; quick ranges end at max. */
  min?: string
  max?: string
  /** Adds a Reset button next to Apply. */
  onReset?: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [from, setFrom] = useState<CalendarDateTime | null>(null)
  const [to, setTo] = useState<CalendarDateTime | null>(null)
  // Fresh drafts each time the panel opens, however it was opened.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setFrom(toPicker(start, utcOffset))
      setTo(toPicker(end, utcOffset))
    }
  }
  const offset = formatUtcOffset(utcOffset)
  const [zone, setZone] = useState('')
  const [zoneOpen, setZoneOpen] = useState(false)
  const [zoneQuery, setZoneQuery] = useState('')
  const zones = useMemo(() => {
    if (!zoneOpen) return []
    // The offset in force at the period start: the editor keeps one fixed offset.
    const at = start ? new Date(utcTimestamp(start)) : new Date()
    const named = Intl.supportedValuesOf('timeZone').flatMap((name) => {
      const minutes = zoneOffset(name, at)
      return minutes === null ? [] : [{ name, minutes }]
    })
    return [...named, ...UTC_OFFSETS.map((minutes) => ({ name: '', minutes }))]
  }, [zoneOpen, start])
  const query = zoneQuery.trim().toLowerCase().replace(/\s+/g, '_')
  const shownZones = zones.filter(({ name, minutes }) =>
    `${name || 'fixed'} utc${formatUtcOffset(minutes)}`
      .toLowerCase()
      .includes(query)
  )
  const fixedLabel = (minutes: number) =>
    `UTC${formatUtcOffset(minutes)} · ${t('qc.zone_fixed_short')}`
  const zoneLabel = zone
    ? `${zone.replace(/_/g, ' ')} · UTC${offset}`
    : fixedLabel(utcOffset)
  const clock = (utc: string) =>
    toOffsetInput(utc, utcOffset).slice(0, 16).replace('T', ' ')
  const summary = quickRange
    ? t(`qc.quick.${quickRange}`)
    : start && end
      ? `${clock(start)} → ${clock(end)}`
      : '—'
  const invalid = !!from && !!to && from.compare(to) >= 0
  const [calendar, setCalendar] = useState(false)
  // A range picked in either calendar sets both days and keeps the typed times.
  const pickRange = (first: CalendarDate, last: CalendarDate) => {
    const day = (date: CalendarDate) => ({
      year: date.year,
      month: date.month,
      day: date.day,
    })
    setFrom((from ?? parseDateTime(`${first}T00:00`)).set(day(first)))
    setTo((to ?? parseDateTime(`${last}T23:59`)).set(day(last)))
    setCalendar(false)
  }
  const toggleCalendar = () => setCalendar((current) => !current)
  const minValue = min ? toPicker(min, utcOffset) : null
  const maxValue = max ? toPicker(max, utcOffset) : null
  // Out-of-bounds drafts are clamped on Apply.
  const clamp = (utc: string) =>
    new Date(
      Math.min(
        max ? utcTimestamp(max) : Infinity,
        Math.max(min ? utcTimestamp(min) : -Infinity, utcTimestamp(utc))
      )
    ).toISOString()

  return (
    <div className="flex min-w-0 flex-col gap-1">
      {trigger === undefined && (
        <span className={fieldClassNames.label}>
          {t('qc.period', { offset })}
        </span>
      )}
      <Popover
        // A toolbar picker sits above a table: open upwards.
        placement={trigger ? 'top-start' : 'bottom-start'}
        isOpen={open}
        onOpenChange={setOpen}
      >
        <PopoverTrigger>
          {trigger ? (
            <Button
              size="sm"
              variant="bordered"
              isDisabled={disabled}
              {...({ autoComplete: 'off' } as object)}
              // Same bordered look as the page's fields.
              className="h-7 gap-1.5 rounded-small border-medium border-default-200 bg-content1 px-2 text-xs text-default-600 data-[hover=true]:border-default-400 aria-expanded:border-default-foreground"
              endContent={<ChevronDownIcon size={14} />}
            >
              {trigger}
            </Button>
          ) : (
            <button
              type="button"
              disabled={disabled}
              // Firefox restores the pre-reload disabled state before hydration.
              {...({ autoComplete: 'off' } as object)}
              // Same look as the map's datastream picker trigger.
              className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-small border-medium border-default-200 bg-content1 px-2 text-left text-small text-default-500 outline-none hover:border-default-400 focus-visible:border-default-foreground aria-expanded:border-default-foreground disabled:cursor-default disabled:opacity-50"
            >
              <span className="truncate tabular-nums">{summary}</span>
              <ChevronDownIcon size={14} className="shrink-0" />
            </button>
          )}
        </PopoverTrigger>
        <PopoverContent className="p-0">
          <div className="flex text-xs">
            <section className="flex w-80 flex-col gap-3 p-4">
              <h4 className="text-sm font-medium">{t('qc.period_absolute')}</h4>
              <Field
                label={t('qc.period_from')}
                minValue={minValue}
                maxValue={maxValue}
                value={from}
                onChange={setFrom}
                onCalendar={toggleCalendar}
              />
              <Field
                label={t('qc.period_to')}
                minValue={minValue}
                maxValue={maxValue}
                value={to}
                onChange={setTo}
                onCalendar={toggleCalendar}
              />
              {calendar && (
                <RangeCalendar
                  aria-label={t('qc.period_absolute')}
                  showMonthAndYearPickers
                  className="self-center"
                  minValue={minValue as never}
                  maxValue={maxValue as never}
                  value={
                    (from && to && !invalid
                      ? { start: from, end: to }
                      : null) as never
                  }
                  onChange={(next: {
                    start: CalendarDate
                    end: CalendarDate
                  }) => next && pickRange(next.start, next.end)}
                />
              )}
              {invalid && (
                <p className="text-danger">{t('observations.invalid_range')}</p>
              )}
              <div className="flex gap-2">
                <Button
                  size="sm"
                  color="primary"
                  radius="sm"
                  isDisabled={!from || !to || invalid}
                  onPress={() => {
                    if (!from || !to) return
                    onChange(
                      clamp(fromOffsetInput(from.toString(), utcOffset)),
                      clamp(fromOffsetInput(to.toString(), utcOffset))
                    )
                    setOpen(false)
                  }}
                >
                  {t('general.apply')}
                </Button>
                {onReset && (
                  <Button
                    size="sm"
                    variant="bordered"
                    radius="sm"
                    className="border-medium border-default-200"
                    onPress={() => {
                      onReset()
                      setOpen(false)
                    }}
                  >
                    {t('general.reset')}
                  </Button>
                )}
              </div>
            </section>
            <section className="w-44 border-l border-default-200 p-2">
              <h4 className="px-2 pb-1 pt-2 text-sm font-medium">
                {t('qc.period_quick')}
              </h4>
              <ul>
                {QUICK.map(({ key, hours, months }) => {
                  const to = max ? new Date(utcTimestamp(max)) : new Date()
                  const from = new Date(to)
                  if (hours) from.setTime(to.getTime() - hours * 3600000)
                  else from.setUTCMonth(from.getUTCMonth() - (months ?? 0))
                  // Only ranges that fit inside the bounds.
                  const outside = !!min && from.getTime() < utcTimestamp(min)
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        disabled={outside}
                        className={`w-full cursor-pointer rounded-small px-2 py-1.5 text-left enabled:hover:bg-default-100 disabled:cursor-default disabled:text-default-300 ${quickRange === key ? 'bg-primary/10 font-medium text-primary' : ''}`}
                        onClick={() => {
                          onQuickRange(
                            key,
                            from.toISOString(),
                            to.toISOString()
                          )
                          setOpen(false)
                        }}
                      >
                        {t(`qc.quick.${key}`)}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          </div>
          <div className="w-full border-t border-default-200 px-4 py-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="text-default-600">{t('qc.utc_offset')}</span>
              <button
                type="button"
                className="flex cursor-pointer items-center gap-1 rounded-small px-2 py-1 hover:bg-default-100"
                title={t('qc.fixed_offset_hint')}
                onClick={() => setZoneOpen((current) => !current)}
              >
                <span className="font-medium">{zoneLabel}</span>
                <ChevronDownIcon
                  size={14}
                  className={zoneOpen ? 'rotate-180' : ''}
                />
              </button>
            </div>
            {zoneOpen && (
              <div className="mt-2 space-y-1">
                <Input
                  size="sm"
                  variant="flat"
                  radius="sm"
                  autoFocus
                  classNames={fieldClassNames}
                  placeholder={t('qc.zone_search')}
                  value={zoneQuery}
                  onValueChange={setZoneQuery}
                />
                <ul className="max-h-40 overflow-y-auto">
                  {shownZones.map(({ name, minutes }, index) => (
                    <li key={name || minutes}>
                      {!name && shownZones[index - 1]?.name !== '' && (
                        <p className="px-2 pb-1 pt-2 font-medium text-default-500">
                          {t('qc.zone_fixed')}
                        </p>
                      )}
                      <button
                        type="button"
                        className={`flex w-full cursor-pointer justify-between gap-3 rounded-small px-2 py-1 text-left hover:bg-default-100 ${name === zone && minutes === utcOffset ? 'bg-primary/10 text-primary' : ''}`}
                        onClick={() => {
                          // Keep the draft on the same instants under the new clock.
                          const shift = (value: CalendarDateTime | null) =>
                            value &&
                            toPicker(
                              fromOffsetInput(value.toString(), utcOffset),
                              minutes
                            )
                          setFrom(shift(from))
                          setTo(shift(to))
                          setZone(name)
                          setZoneOpen(false)
                          setZoneQuery('')
                          onOffsetChange(minutes)
                        }}
                      >
                        <span className="truncate">
                          {name ? name.replace(/_/g, ' ') : fixedLabel(minutes)}
                        </span>
                        {name && (
                          <span className="shrink-0 tabular-nums text-default-500">
                            UTC{formatUtcOffset(minutes)}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

/** One date-time on the selected clock; the icon toggles the range calendar. */
function Field({
  label,
  value,
  onChange,
  onCalendar,
  minValue,
  maxValue,
}: {
  label: string
  minValue: CalendarDateTime | null
  maxValue: CalendarDateTime | null
  value: CalendarDateTime | null
  onChange: (value: CalendarDateTime) => void
  onCalendar: () => void
}) {
  return (
    <DateInput
      label={label}
      labelPlacement="outside"
      value={value as never}
      minValue={minValue as never}
      maxValue={maxValue as never}
      granularity="minute"
      hourCycle={24}
      hideTimeZone
      variant="flat"
      size="sm"
      radius="sm"
      classNames={{
        label: fieldClassNames.label,
        inputWrapper: 'h-8 min-h-8 shadow-none',
        input: 'text-xs',
      }}
      onChange={(next) => next && onChange(next as unknown as CalendarDateTime)}
      endContent={
        <button
          type="button"
          aria-label={label}
          className="cursor-pointer text-default-500 hover:text-default-700"
          onClick={onCalendar}
        >
          <svg
            width={16}
            height={16}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <rect x={3} y={4} width={18} height={18} rx={2} />
            <path d="M16 2v4M8 2v4M3 10h18" />
          </svg>
        </button>
      }
    />
  )
}
