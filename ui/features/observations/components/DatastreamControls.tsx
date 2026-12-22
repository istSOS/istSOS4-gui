'use client'

import MapChecklistFilter from '@/features/map/components/MapChecklistFilter'
import { datastreamChecklistGroups } from '@/features/map/lib/datastreamChecklist'
import {
  getThingSourceKey,
  getThingSourceLabel,
} from '@/features/map/lib/leafletMapHelpers'
import type { Thing } from '@/types/domain'
import { Popover, PopoverContent, PopoverTrigger } from '@heroui/popover'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { MoreIcon } from '@/components/icons'

import { type DatastreamChoice } from '../lib/datastreamSelection'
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
  // The modal's focus trap blocks inputs portalled to <body>: keep it inside.
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const listed = listedKeys
    .map((key) => choices.find((choice) => choice.key === key))
    .filter((choice): choice is DatastreamChoice => !!choice)
  const groups = useMemo(
    () =>
      datastreamChecklistGroups(
        choices.map((choice) => {
          const source = (choice.thing ?? choice.datastream) as Thing
          return {
            key: choice.key,
            name: String(choice.datastream.name ?? ''),
            id: choice.datastream['@iot.id'] ?? choice.datastream.id,
            thing: String(choice.thing?.name ?? ''),
            sourceKey: getThingSourceKey(source),
            sourceLabel: getThingSourceLabel(source),
            extra: `${choice.datastream.ObservedProperty?.name ?? ''} ${choice.datastream.unitOfMeasurement?.symbol ?? ''}`,
            selected: listedKeys.includes(choice.key),
          }
        }),
        query
      ),
    [choices, query, listedKeys]
  )
  // The last plotted stream stays: the chart needs one.
  const sole = (key: string) => activeKeys.length === 1 && activeKeys[0] === key
  const setListed = (key: string, selected: boolean) => {
    if (selected === listedKeys.includes(key)) return
    if (!selected) {
      if (!sole(key)) onRemove(key)
    }
    // Plot it straight away while there is a free slot.
    else if (activeKeys.length < (snapshots ? 1 : 2)) onToggle(key)
    else onList(key)
  }
  return (
    <div ref={setContainer} className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-default-600">
        {t('observations.datastreams')}
      </span>
      <MapChecklistFilter
        className="w-full"
        triggerClassName=""
        portalContainer={container ?? undefined}
        groups={groups}
        search={query}
        onSearchChange={setQuery}
        name={t('map.datastreams')}
        triggerLabel={listed.map((choice) => choice.datastream.name).join(', ')}
        allLabel={t('map.all_datastreams')}
        noneLabel={t('map.no_datastreams_selected')}
        searchLabel={t('map.datastream_search')}
        emptyLabel={t('map.datastream_no_results')}
        selectedCount={listed.length}
        total={choices.length}
        onToggle={setListed}
        onToggleAll={(selected) =>
          choices.forEach((choice) => setListed(choice.key, selected))
        }
        onToggleResults={(keys, selected) =>
          keys.forEach((key) => setListed(key, selected))
        }
        // A click on the name plots or hides the stream, as in the legend.
        onItemSelect={(key) => {
          if (!listedKeys.includes(key)) setListed(key, true)
          else if (!sole(key)) onToggle(key)
        }}
        activeKey={activeKeys[0]}
      />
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
