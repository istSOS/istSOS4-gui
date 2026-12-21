'use client'

import { useTranslation } from 'react-i18next'

import ObservationQuality from './ObservationQuality'

import { phenomenonTimeEnd } from '../../../lib/phenomenonTime'
import { rawText } from '../../qc/lib/bitmask'
import { formatObservationTime } from '../../qc/lib/timezone'
import type { TooltipReading } from '../lib/observationTooltip'

export default function CompactObservationTooltip({
  readings,
  utcOffset,
  onExplainOpenChange,
}: {
  readings: TooltipReading[]
  utcOffset: number
  onExplainOpenChange?: (open: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <div
      className="max-w-[min(420px,calc(100vw-32px))] divide-y divide-default-200 text-xs leading-5 text-foreground"
      data-observation-tooltip
    >
      {readings.map(({ entry, row, tag, color }) => (
        <section key={entry.id} className="py-1.5 first:pt-0 last:pb-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-default-700">
            {color && (
              <span
                aria-hidden
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: color }}
              />
            )}
            {tag && (
              <span
                className="rounded bg-default-100 px-1"
                title={
                  entry.asOf
                    ? `${t('as_of.chart.marker_snapshot')}: ${formatObservationTime(entry.asOf, utcOffset)}`
                    : undefined
                }
              >
                {tag}
              </span>
            )}
            <span
              className="truncate"
              title={entry.datastreamName ?? entry.name}
            >
              {entry.datastreamName ?? entry.name}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-4 tabular-nums">
            <strong className="text-sm" title={rawText(row.rawValue)}>
              {typeof row.rawValue === 'number'
                ? String(+row.rawValue.toFixed(3))
                : rawText(row.rawValue)}
              {entry.unit && (
                <span className="ml-1 text-[11px] font-normal text-default-500">
                  {entry.unit}
                </span>
              )}
            </strong>
            <time
              className="text-[11px] text-default-500"
              dateTime={phenomenonTimeEnd(row.time) ?? undefined}
            >
              {formatObservationTime(row.time, utcOffset)}
            </time>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-default-500">
            <span>{t('qc.quality')}</span>
            <ObservationQuality
              row={row}
              entry={entry}
              onExplainOpenChange={onExplainOpenChange}
            />
          </div>
        </section>
      ))}
    </div>
  )
}
