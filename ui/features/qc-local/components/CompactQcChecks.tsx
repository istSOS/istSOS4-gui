'use client'

import { CheckDefinition } from '@/features/qc/components/QcQualityDetails'
import { checkIssue } from '@/features/qc/lib/checks'
import type { Constraint } from '@/features/qc/lib/types'
import { Tooltip } from '@heroui/tooltip'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Execution preferences only; the stored Datastream definitions stay read-only. */
export default function CompactQcChecks({
  constraints,
  slots,
  onSlots,
  disabled,
  metrics,
  aside,
  children,
}: {
  constraints: Constraint[]
  slots: number[]
  onSlots: (slots: number[]) => void
  disabled: boolean
  metrics?: ReactNode
  /** Page controls at the far right, apart from the run menu. */
  aside?: ReactNode
  /** Run menu, next to the checks it runs. */
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    // One toolbar row: a toggle chip per stored check, run menu, metrics.
    <section
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-default-200 bg-content1 px-3 py-2"
      aria-label={t('qc.workflow.stored_checks')}
    >
      <h2 className="text-sm font-semibold">{t('qc.local.control_title')}</h2>
      <div className="flex flex-wrap items-center gap-1.5">
        {constraints.map((constraint, index) => {
          const slot = index + 1
          const issue = checkIssue(constraint)
          const on = slots.includes(slot)
          const title = `${slot} · ${t(`qc.workflow.tests.${constraint.type}`, { defaultValue: constraint.type })}`
          return (
            <Tooltip
              key={slot}
              delay={300}
              content={
                <div className="max-w-xs space-y-1 p-1 text-xs">
                  <CheckDefinition constraint={constraint} />
                  {issue && (
                    <p className="text-warning-700">
                      {t('qc.workflow.check_unavailable')} · {issue}
                    </p>
                  )}
                  <p className="text-default-500">
                    {t('qc.workflow.stored_only')}
                  </p>
                </div>
              }
            >
              <button
                type="button"
                aria-pressed={on}
                disabled={disabled || !!issue}
                className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors disabled:cursor-default disabled:opacity-50 ${on ? 'border-primary/40 bg-primary/10 font-medium text-primary' : 'border-default-200 text-default-500 enabled:hover:bg-default-100'}`}
                onClick={() =>
                  onSlots(
                    on
                      ? slots.filter((value) => value !== slot)
                      : [...slots, slot].sort((a, b) => a - b)
                  )
                }
              >
                {on && <span aria-hidden="true">✓</span>}
                {title}
              </button>
            </Tooltip>
          )
        })}
      </div>
      {children}
      <div className="min-w-0">{metrics}</div>
      {aside && <div className="ml-auto">{aside}</div>}
    </section>
  )
}
