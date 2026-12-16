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
  scope,
  onScope,
  onSelect,
  disabled,
}: {
  human?: boolean
  overview: Overview
  scope: 'all' | 'visible'
  onScope: (scope: 'all' | 'visible') => void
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
      className="min-w-0 space-y-1.5 px-4 py-2 text-xs"
    >
      <label className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{title}</span>
        <select
          className="rounded-md bg-default-100 px-2 py-0.5 text-xs"
          value={scope}
          disabled={disabled}
          onChange={(event) => onScope(event.target.value as 'all' | 'visible')}
        >
          <option value="all">{t('qc.local.full_dataset')}</option>
          <option value="visible">{t('qc.local.visible_interval')}</option>
        </select>
      </label>
      <div
        aria-hidden="true"
        className="flex h-3 overflow-hidden rounded-sm bg-default-100"
      >
        {items.map(({ key, color, percentage }) => (
          <span
            key={key}
            style={{ backgroundColor: color, width: `${percentage}%` }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {items.map(({ key, color, count, label, percentage }) => (
          <button
            key={key}
            type="button"
            disabled={disabled || !count || (human && key === 'unknown')}
            onClick={() => onSelect(human ? `review_${key}` : key)}
            className="inline-flex items-center gap-1.5 rounded px-0.5 enabled:hover:bg-default-100"
            title={t(
              human ? 'qc.local.review_band_help' : 'qc.local.select_category'
            )}
          >
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            {label}: {count.toLocaleString()} ({percentage.toFixed(1)}%)
          </button>
        ))}
      </div>
    </section>
  )
}
