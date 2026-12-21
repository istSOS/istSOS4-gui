'use client'

import { Input } from '@heroui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@heroui/popover'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronDownIcon, MoreIcon, SearchIcon } from '@/components/icons'

import {
  type DatastreamChoice,
  searchDatastreams,
} from '../lib/datastreamSelection'
import {
  SERIES_COLORS,
  type SeriesAppearance,
  type SeriesAppearances,
  resolveAppearance,
} from '../lib/seriesAppearance'

// Segmented control, as in the chart's view switch.
const segmentGroup = 'inline-flex gap-0.5 rounded-lg bg-default-100 p-0.5'
const segment =
  'rounded-md px-2.5 py-1 text-xs font-medium text-default-600 hover:text-foreground aria-pressed:bg-content1 aria-pressed:text-primary aria-pressed:shadow-sm'

export function StyleMenu({
  styleKey,
  name,
  style,
  color,
  onChange,
}: {
  styleKey: string
  name: string
  style?: SeriesAppearance
  color: string
  onChange: (key: string, value: SeriesAppearance | null) => void
}) {
  const { t } = useTranslation()
  const current = resolveAppearance(style, color)
  const update = (patch: SeriesAppearance) =>
    onChange(styleKey, { ...style, ...patch })
  return (
    <Popover placement="bottom-end" classNames={{ base: 'z-[6200]' }}>
      <PopoverTrigger>
        <button
          type="button"
          className="rounded-full p-0.5 text-default-500 hover:bg-default-100"
          aria-label={t('observations.style_for', {
            name: name,
          })}
        >
          <MoreIcon size={14} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 items-stretch gap-3 p-3">
        <p className="truncate text-xs font-semibold text-default-700">
          {name}
        </p>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-default-500">
            {t('observations.display_as')}
          </span>
          <div className={`${segmentGroup} w-full`} role="group">
            {(['line', 'bar'] as const).map((type) => (
              <button
                key={type}
                type="button"
                aria-pressed={current.type === type}
                className={`${segment} flex-1`}
                onClick={() => update({ type })}
              >
                {t(`observations.chart_types.${type}`)}
              </button>
            ))}
          </div>
        </div>
        {current.type === 'line' && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-default-500">
              {t('observations.line')}
            </span>
            <div className={`${segmentGroup} w-full`} role="group">
              {(['solid', 'dashed', 'dotted', 'none'] as const).map((line) => (
                <button
                  key={line}
                  type="button"
                  aria-pressed={current.line === line}
                  aria-label={t(`observations.lines.${line}`)}
                  title={t(`observations.lines.${line}`)}
                  className={`${segment} flex flex-1 items-center justify-center py-2`}
                  onClick={() =>
                    update({
                      line,
                      ...(line === 'none' ? { points: true } : {}),
                    })
                  }
                >
                  {line === 'none' ? (
                    <span
                      aria-hidden
                      className="h-2 w-2 rounded-full"
                      style={{ background: current.color }}
                    />
                  ) : (
                    <span
                      aria-hidden
                      className="block w-6 border-t-2"
                      style={{
                        borderTopStyle: line,
                        borderColor: current.color,
                      }}
                    />
                  )}
                </button>
              ))}
            </div>
            <label className="mt-1 flex items-center gap-2 text-xs text-default-700">
              <input
                type="checkbox"
                checked={current.points}
                disabled={current.line === 'none'}
                onChange={(event) => update({ points: event.target.checked })}
              />
              {t('observations.points')}
            </label>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-xs text-default-500">
            {t('observations.color')}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {SERIES_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={t('observations.use_color', { color })}
                aria-pressed={current.color.toLowerCase() === color}
                className="h-5 w-5 rounded-full aria-pressed:ring-2 aria-pressed:ring-default-foreground aria-pressed:ring-offset-2"
                style={{ background: color }}
                onClick={() => update({ color })}
              />
            ))}
            <label
              title={t('observations.custom_color')}
              className="relative h-5 w-5 cursor-pointer overflow-hidden rounded-full border-medium border-dashed border-default-300"
            >
              <input
                type="color"
                aria-label={t('observations.custom_color')}
                className="absolute inset-0 cursor-pointer opacity-0"
                value={current.color}
                onChange={(event) => update({ color: event.target.value })}
              />
              <span
                aria-hidden
                className="absolute inset-0 flex items-center justify-center text-[11px] leading-none text-default-500"
              >
                +
              </span>
            </label>
          </div>
        </div>
        <button
          type="button"
          className="self-start text-xs text-primary hover:underline"
          onClick={() => onChange(styleKey, null)}
        >
          {t('observations.reset_style')}
        </button>
      </PopoverContent>
    </Popover>
  )
}

const colorFor = (
  key: string,
  activeKeys: string[],
  styles: SeriesAppearances
) =>
  resolveAppearance(
    styles[key],
    activeKeys.indexOf(key) === 0 ? SERIES_COLORS[0] : '#fb923c'
  )

/**
 * Multiple select of the chart's datastreams, styled like the map filters and
 * grouped by station. Any number can be listed; the legend picks the (up to
 * two) plotted ones. Lives in the modal's DOM: a portalled popover fights the
 * modal's focus trap.
 */
export default function DatastreamControls({
  choices,
  listedKeys,
  activeKeys,
  onToggle,
  onList,
  onRemove,
  snapshots,
}: {
  choices: DatastreamChoice[]
  listedKeys: string[]
  activeKeys: string[]
  onToggle: (key: string) => void
  onList: (key: string) => void
  onRemove: (key: string) => void
  snapshots: boolean
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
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
  const listed = listedKeys
    .map((key) => choices.find((choice) => choice.key === key))
    .filter((choice): choice is DatastreamChoice => !!choice)
  const groups = useMemo(() => {
    const byStation = new Map<string, DatastreamChoice[]>()
    for (const choice of searchDatastreams(choices, query)) {
      const station = [
        choice.thing?.__sourceName ?? choice.datastream.__sourceName,
        choice.thing?.name,
      ]
        .filter(Boolean)
        .join(' · ')
      byStation.set(station, [...(byStation.get(station) ?? []), choice])
    }
    return [...byStation]
  }, [choices, query])
  const toggle = (key: string) => {
    if (listedKeys.includes(key)) onRemove(key)
    // Plot it straight away while there is a free slot.
    else if (activeKeys.length < (snapshots ? 1 : 2)) onToggle(key)
    else onList(key)
  }
  return (
    <div
      ref={root}
      className="relative flex min-w-0 flex-col gap-1 text-xs text-default-600"
    >
      <span id="chart-datastreams-label">{t('observations.datastreams')}</span>
      <button
        type="button"
        aria-labelledby="chart-datastreams-label"
        aria-expanded={open}
        className="flex h-8 w-full items-center gap-2 rounded-small border-medium border-default-200 bg-content1 px-2 text-xs text-foreground transition-colors hover:border-default-400 aria-expanded:border-default-foreground"
        onClick={() => setOpen((open) => !open)}
      >
        <SearchIcon size={14} className="shrink-0 text-default-500" />
        <span className="min-w-0 flex-1 truncate text-left">
          {listed.map((choice) => choice.datastream.name).join(', ')}
        </span>
        <span className="text-xs tabular-nums text-default-500">
          {listed.length}/{choices.length}
        </span>
        <ChevronDownIcon size={14} className="shrink-0 text-default-500" />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t('observations.datastreams')}
          className="absolute left-0 top-full z-30 mt-1 w-96 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-large border border-default-200 bg-content1 shadow-large"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setOpen(false)
            }
          }}
        >
          <div className="border-b border-default-100 p-2">
            <Input
              autoFocus
              aria-label={t('observations.search_streams')}
              placeholder={t('observations.search_streams')}
              size="sm"
              variant="bordered"
              startContent={<SearchIcon size={16} />}
              value={query}
              onValueChange={setQuery}
              isClearable
              onClear={() => setQuery('')}
            />
            <p className="mt-2 px-1 text-[11px] text-default-500">
              {t('observations.max_streams')}
            </p>
          </div>
          <ul
            className="max-h-[min(50vh,24rem)] overflow-y-auto px-2 pb-2 [scrollbar-width:thin]"
            aria-label={t('observations.search_results')}
          >
            {groups.map(([station, items]) => (
              <li key={station}>
                <div className="truncate px-1 pb-1 pt-2 text-[11px] font-medium text-default-500">
                  {station}
                </div>
                <ul>
                  {items.map((choice) => {
                    const on = listedKeys.includes(choice.key)
                    return (
                      <li key={choice.key}>
                        <button
                          type="button"
                          aria-pressed={on}
                          // The last plotted stream stays: the chart needs one.
                          disabled={
                            on &&
                            activeKeys.length === 1 &&
                            activeKeys[0] === choice.key
                          }
                          title={choice.label}
                          className="flex w-full min-w-0 items-center gap-2 rounded-md px-1 py-1.5 text-left text-xs hover:bg-default-100 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary aria-pressed:text-primary disabled:cursor-default"
                          onClick={() => toggle(choice.key)}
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
                          <span className="truncate font-medium">
                            {choice.datastream.name}
                          </span>
                          <span className="truncate text-default-500">
                            {[
                              choice.datastream.ObservedProperty?.name,
                              choice.datastream.unitOfMeasurement?.symbol,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </li>
            ))}
            {!groups.length && (
              <li role="status" className="px-1 py-3 text-xs text-default-500">
                {t('observations.no_streams')}
              </li>
            )}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * Chart legend of the listed streams: a click plots or hides one (up to two
 * plotted; a third replaces the second), ⋯ sets a plotted stream's style.
 */
export function StreamLegend({
  choices,
  listedKeys,
  activeKeys,
  onToggle,
  styles,
  onStyleChange,
  rawKeys,
  onToggleRaw,
}: {
  choices: DatastreamChoice[]
  listedKeys: string[]
  activeKeys: string[]
  onToggle: (key: string) => void
  styles: SeriesAppearances
  onStyleChange: (key: string, value: SeriesAppearance | null) => void
  /** Aggregated chart: streams whose raw observations are drawn too; a
   *  click on a plotted chip turns them on or off. */
  rawKeys?: string[]
  onToggleRaw?: (key: string) => void
}) {
  const { t } = useTranslation()
  return (
    <ul
      className="flex flex-wrap items-center gap-1.5"
      aria-label={t('observations.stream_legend')}
    >
      {listedKeys.map((key) => {
        const choice = choices.find((choice) => choice.key === key)
        if (!choice) return null
        const on = activeKeys.includes(key)
        const style = colorFor(key, activeKeys, styles)
        const toggleRaw = on && rawKeys && onToggleRaw
        // Coloured while the stream's own (raw) line is drawn.
        const drawn = on && (!rawKeys || rawKeys.includes(key))
        return (
          <li
            key={key}
            className={`flex items-center rounded-full border pr-0.5 text-[11px] leading-none ${on ? 'border-default-200 bg-content1' : 'border-dashed border-default-300 text-default-400'}`}
          >
            <button
              type="button"
              aria-pressed={toggleRaw ? drawn : on}
              // The last plotted stream stays: the chart needs one.
              disabled={!toggleRaw && on && activeKeys.length === 1}
              title={
                toggleRaw
                  ? `${choice.label} · ${t('observations.resolution.with_raw')}`
                  : choice.label
              }
              className="flex items-center gap-1 rounded-full py-1 pl-2 pr-1 disabled:cursor-default"
              onClick={() => (toggleRaw ? onToggleRaw(key) : onToggle(key))}
            >
              {style.type === 'bar' ? (
                <span
                  aria-hidden
                  className="h-2 w-2 rounded-sm"
                  style={{ background: drawn ? style.color : '#d4d4d8' }}
                />
              ) : (
                <span
                  aria-hidden
                  className="w-3.5 border-t-2"
                  style={{
                    borderColor: drawn ? style.color : '#d4d4d8',
                    borderTopStyle:
                      style.line === 'none' ? 'dotted' : style.line,
                  }}
                />
              )}
              <span className={on ? 'text-default-700' : ''}>
                {choice.datastream.name}
              </span>
              {choice.datastream.unitOfMeasurement?.symbol && (
                <span className="text-default-400">
                  ({choice.datastream.unitOfMeasurement.symbol})
                </span>
              )}
            </button>
            {drawn && (
              <StyleMenu
                styleKey={key}
                name={choice.datastream.name}
                style={styles[key]}
                color={style.color}
                onChange={onStyleChange}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}
