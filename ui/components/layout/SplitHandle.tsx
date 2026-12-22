'use client'

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export type SplitView = 'chart' | 'both' | 'table'

const VIEW_ICONS: Record<SplitView, ReactNode> = {
  chart: <path d="M3 17l5-6 4 3 6-8 3 3" />,
  both: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 13h18M6 10l3-3 3 2 4-3M3 16.5h18" />
    </>
  ),
  table: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M3 15h18M10 4v16" />
    </>
  ),
}

/** Segmented control between a chart (above) and its table (below): chart
 * only, both or table only, all visible at once. */
export default function SplitHandle({
  view,
  onView,
}: {
  view: SplitView
  onView: (view: SplitView) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex shrink-0 justify-end">
      <div
        className="inline-flex gap-0.5 rounded-lg bg-default-100 p-0.5"
        role="group"
        aria-label={t('observations.view.label')}
      >
        {(['chart', 'both', 'table'] as const).map((item) => (
          <button
            key={item}
            type="button"
            aria-pressed={view === item}
            className="flex items-center gap-1.5 rounded-md px-2.5 py-0.5 text-xs font-medium text-default-600 hover:text-foreground aria-pressed:bg-content1 aria-pressed:text-primary aria-pressed:shadow-sm"
            onClick={() => onView(item)}
          >
            <svg
              aria-hidden
              viewBox="0 0 24 24"
              className="h-3.5 w-3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {VIEW_ICONS[item]}
            </svg>
            {t(`observations.view.${item}`)}
          </button>
        ))}
      </div>
    </div>
  )
}
