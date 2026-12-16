'use client'

import Button from '@/features/qc/components/QcButton'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { REFERENCE_COLORS, type ReferenceInfo } from '../lib/references'

export default function ReferenceDatastreams({
  options,
  references,
  visible,
  disabled,
  primaryIndex,
  onAdd,
  onRemove,
  onVisible,
}: {
  options: {
    name: string
    thing: string
    sourceId: string
    id: string
    unit: string
  }[]
  references: ReferenceInfo[]
  visible: Record<string, boolean>
  disabled: boolean
  primaryIndex: number
  onAdd: (index: number) => void
  onRemove: (slot: string) => void
  onVisible: (slot: string, visible: boolean) => void
}) {
  const { t } = useTranslation()
  const [choice, setChoice] = useState('')
  return (
    <section
      className="space-y-1 rounded-lg border border-default-200 bg-content1 px-4 py-2 text-xs"
      aria-label={t('qc.local.references')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong>
          {t('qc.local.references')} ({references.length}/2)
        </strong>
        <select
          aria-label={t('qc.local.reference_stream')}
          value={choice}
          disabled={disabled || references.length >= 2}
          onChange={(e) => setChoice(e.target.value)}
          className="max-w-full rounded border border-default-200 bg-content1 px-2 py-1"
        >
          <option value="">{t('qc.local.reference_choose')}</option>
          {options.map(
            (stream, index) =>
              index !== primaryIndex &&
              !references.some(
                (ref) =>
                  ref.sourceId === stream.sourceId && ref.id === stream.id
              ) && (
                <option key={index} value={String(index)}>
                  {stream.thing} / {stream.name} · {stream.sourceId} (
                  {stream.unit})
                </option>
              )
          )}
        </select>
        <Button
          size="sm"
          variant="flat"
          isDisabled={disabled || choice === '' || references.length >= 2}
          onPress={() => {
            onAdd(Number(choice))
            setChoice('')
          }}
        >
          {t('qc.local.reference_add')}
        </Button>
        <span className="text-default-500">
          {t('qc.local.reference_readonly')}
        </span>
      </div>
      {references.map((ref) => (
        <div key={ref.slot} className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={visible[ref.slot] !== false}
              onChange={(e) => onVisible(ref.slot, e.target.checked)}
            />
            <span style={{ color: REFERENCE_COLORS[ref.slot] }}>
              {ref.slot === 'ref1' ? 'R1' : 'R2'} · {ref.name} ({ref.unit})
            </span>
          </label>
          <span>
            {ref.count.toLocaleString()} {t('qc.local.reference_observations')}
          </span>
          {(ref.invalidTimestamps > 0 || ref.duplicateObservations > 0) && (
            <span className="text-warning-700">
              {t('qc.local.reference_time_issues', {
                invalid: ref.invalidTimestamps,
                duplicates: ref.duplicateObservations,
              })}
            </span>
          )}
          <Button
            size="sm"
            variant="light"
            isDisabled={disabled}
            onPress={() => onRemove(ref.slot)}
          >
            {t('qc.local.reference_remove')}
          </Button>
        </div>
      ))}
    </section>
  )
}
