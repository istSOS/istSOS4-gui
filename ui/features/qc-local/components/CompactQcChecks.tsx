'use client'

import Button from '@/features/qc/components/QcButton'
import QcExplanation from '@/features/qc/components/QcExplanation'
import { CheckDefinition } from '@/features/qc/components/QcQualityDetails'
import { checkIssue, runnableSlots } from '@/features/qc/lib/checks'
import type { Constraint } from '@/features/qc/lib/types'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

/** Execution preferences only; the stored Datastream definitions stay read-only. */
export default function CompactQcChecks({
  constraints,
  slots,
  onSlots,
  disabled,
  metrics,
  children,
}: {
  constraints: Constraint[]
  slots: number[]
  onSlots: (slots: number[]) => void
  disabled: boolean
  metrics?: ReactNode
  children: ReactNode
}) {
  const { t } = useTranslation()
  const available = runnableSlots(constraints)
  return (
    <section
      className="grid items-start gap-x-4 gap-y-1.5 rounded-lg border border-default-200 bg-content1 px-4 py-2 xl:grid-cols-[minmax(max-content,0.9fr)_minmax(max-content,1fr)_auto]"
      aria-label={t('qc.workflow.stored_checks')}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">
          {t('qc.local.control_title')}
        </h2>
        <span className="rounded-md bg-default-100 px-2 py-0.5 text-xs font-medium">
          {t('qc.local.qc_toolbar', {
            selected: slots.length,
            available: available.length,
          })}
        </span>
      </div>
      <div className="xl:row-span-2 xl:self-center">{metrics}</div>
      <div className="flex flex-wrap items-center gap-2 xl:row-span-2 xl:self-center xl:[&>button]:min-w-28">
        {children}
      </div>
      <details className="xl:col-start-1 xl:col-end-[-1] [&:not([open])]:xl:col-end-2">
        <summary className="cursor-pointer text-sm text-primary">
          {t('qc.local.configure_checks')}
        </summary>
        <Button
          size="sm"
          variant="light"
          isDisabled={disabled || slots.length === available.length}
          onPress={() => onSlots(available)}
        >
          {t('qc.local.select_checks')}
        </Button>
        <p className="my-1 text-xs text-default-500">
          {t('qc.workflow.stored_only')}
        </p>
        <div className="divide-y divide-default-200">
          {constraints.map((constraint, index) => {
            const slot = index + 1
            const issue = checkIssue(constraint)
            const title = `${slot} · ${t(`qc.workflow.tests.${constraint.type}`, { defaultValue: constraint.type })}`
            return (
              <div
                key={slot}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-xs"
              >
                <label className="flex items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={slots.includes(slot)}
                    disabled={disabled || !!issue}
                    onChange={(event) =>
                      onSlots(
                        event.target.checked
                          ? [...slots, slot].sort((a, b) => a - b)
                          : slots.filter((value) => value !== slot)
                      )
                    }
                  />
                  {title}
                </label>
                <QcExplanation
                  title={title}
                  icon
                  content={<CheckDefinition constraint={constraint} />}
                >
                  {null}
                </QcExplanation>
                <span className="break-words text-default-500">
                  {Object.entries(constraint)
                    .filter(([key]) => key !== 'type')
                    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
                    .join(' · ')}
                </span>
                {issue && (
                  <span className="text-warning-700">
                    {t('qc.workflow.check_unavailable')} · {issue}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      </details>
    </section>
  )
}
