'use client'

import { VERDICT_COLORS, type Verdict } from '@/features/qc/lib/bitmask'
import { useTranslation } from 'react-i18next'

export type Overview = {
  total: number
  counts: Partial<Record<Verdict, number>>
  reviewCounts?: Record<string, number>
  changed: number
}
const primary: Verdict[] = ['pass', 'partial', 'missing', 'failed']

export default function QualityOverview({
  overview,
  human = false,
  onSelect,
  disabled,
}: {
  human?: boolean
  overview: Overview
  onSelect: (category: string) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const categories = human
    ? ['not_reviewed', 'accepted', 'rejected', 'unknown']
    : [
        ...primary,
        ...(Object.keys(overview.counts) as Verdict[]).filter(
          (key) => !primary.includes(key) && (overview.counts[key] ?? 0) > 0
        ),
      ]
  const items = categories.map((key) => {
    const count =
      (human
        ? overview.reviewCounts?.[key]
        : overview.counts[key as Verdict]) ?? 0
    return {
      key,
      count,
      label: t(human && key !== 'unknown' ? `qc.${key}` : `qc.verdict.${key}`),
      color: VERDICT_COLORS[key === 'not_reviewed' ? 'none' : (key as Verdict)],
      percentage: overview.total ? (count / overview.total) * 100 : 0,
    }
  })
  const title = t(human ? 'qc.human_review' : 'qc.quality')
  return (
    <section
      aria-label={title}
      className="min-w-0 space-y-1 px-3 py-1.5 text-xs"
    >
      <span className="font-semibold">{title}</span>
      <div
        aria-hidden="true"
        className="flex h-2 overflow-hidden rounded-sm bg-default-100"
      >
        {items.map(({ key, color, percentage }) => (
          <span
            key={key}
            style={{ backgroundColor: color, width: `${percentage}%` }}
          />
        ))}
      </div>
      {/* All categories on one line; the share sits in the hover chip. */}
      <div className="flex gap-x-3 whitespace-nowrap">
        {items.map(({ key, color, count, label, percentage }) => (
          <span key={key} className="group relative inline-flex">
            <button
              key={key}
              type="button"
              disabled={disabled || !count || (human && key === 'unknown')}
              onClick={() => onSelect(human ? `review_${key}` : key)}
              className="inline-flex items-center gap-1.5 rounded px-0.5 enabled:hover:bg-default-100"
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: color }}
              />
              {label}: {count.toLocaleString()}
            </button>
            {/* Same chip as the chart tooltips, above. */}
            <span
              aria-hidden
              className="pointer-events-none absolute bottom-full left-0 z-50 mb-1.5 hidden w-max max-w-xs whitespace-normal rounded-lg border border-default-200 bg-content1 px-2 py-1 text-[11px] text-default-700 shadow-[0_6px_20px_rgba(15,23,42,0.10)] group-hover:block"
            >
              <strong className="tabular-nums">
                {label}: {count.toLocaleString()} ({percentage.toFixed(1)}%)
              </strong>
              <span className="block text-default-500">
                {t(
                  human
                    ? 'qc.local.review_band_help'
                    : 'qc.local.select_category'
                )}
              </span>
            </span>
          </span>
        ))}
      </div>
    </section>
  )
}
