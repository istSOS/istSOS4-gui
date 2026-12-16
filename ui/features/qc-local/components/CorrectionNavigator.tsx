'use client'

import Button from '@/features/qc/components/QcButton'
import {
  formatObservationTime,
  fromOffsetInput,
  toOffsetInput,
  utcTimestamp,
} from '@/features/qc/lib/timezone'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export type Navigation = {
  mode: 'browse' | 'issues'
  total: number
  position: number
  range: [number, number] | null
  focus: string | null
  offset?: number
  observation?: Record<string, string>
}
export default function CorrectionNavigator({
  navigation,
  disabled,
  utcOffset,
  onNavigate,
  onSelectFocus,
}: {
  navigation: Navigation | null
  disabled: boolean
  utcOffset: number
  onNavigate: (payload: Record<string, unknown>) => void
  onSelectFocus: () => void
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<'browse' | 'issues'>('browse')
  const [category, setCategory] = useState('failed')
  const [preset, setPreset] = useState('168')
  const [hours, setHours] = useState('168')
  const [overlap, setOverlap] = useState('0')
  const [date, setDate] = useState('')
  const [sourceMode, setSourceMode] = useState(navigation?.mode)
  if (sourceMode !== navigation?.mode) {
    setSourceMode(navigation?.mode)
    setMode(navigation?.mode ?? 'browse')
  }
  const duration = Number(hours) * 3600000
  const valid =
    Number.isFinite(duration) &&
    duration > 0 &&
    Number(overlap) >= 0 &&
    Number(overlap) * 3600000 < duration
  const navigate = (action: string) =>
    onNavigate({
      mode,
      category,
      duration,
      overlap: mode === 'browse' ? Number(overlap) * 3600000 : 0,
      action,
      ...(action === 'date' ? { at: utcTimestamp(date) } : {}),
    })
  const control =
    'h-8 max-w-full rounded border border-default-200 bg-content1 px-2 text-xs'
  return (
    <section
      className="flex flex-wrap items-center gap-2 rounded-lg border border-default-200 bg-content1 px-4 py-2 text-xs"
      aria-label={t('qc.local.correction_navigation')}
    >
      <select
        aria-label={t('qc.local.navigation_mode')}
        className={control}
        value={mode}
        disabled={disabled}
        onChange={(e) => setMode(e.target.value as 'browse' | 'issues')}
      >
        <option value="browse">{t('qc.local.browse_series')}</option>
        <option value="issues">{t('qc.local.navigate_issues')}</option>
      </select>
      {mode === 'issues' && (
        <select
          aria-label={t('qc.local.issue_category')}
          className={control}
          value={category}
          disabled={disabled}
          onChange={(e) => setCategory(e.target.value)}
        >
          {[
            'failed',
            'pending',
            'changed',
            'selected',
            'accepted',
            'rejected',
            'not_reviewed',
          ].map((key) => (
            <option key={key} value={key}>
              {t(
                ['accepted', 'rejected', 'not_reviewed'].includes(key)
                  ? `qc.${key}`
                  : `qc.workflow.filters.${key}`
              )}
            </option>
          ))}
        </select>
      )}
      <label className="flex items-center gap-1">
        {t('qc.local.inspection_window')}{' '}
        <select
          className={control}
          value={preset}
          disabled={disabled}
          onChange={(e) => {
            setPreset(e.target.value)
            if (e.target.value !== 'custom') setHours(e.target.value)
          }}
        >
          {['1', '6', '24', '72', '168', '336', '720'].map((value) => (
            <option key={value} value={value}>
              {Number(value) <= 24 ? `${value}h` : `${Number(value) / 24}d`}
            </option>
          ))}
          <option value="custom">{t('qc.local.custom_duration')}</option>
        </select>
      </label>
      {preset === 'custom' && (
        <label>
          {t('qc.local.hours')}{' '}
          <input
            className={`${control} w-20`}
            type="number"
            min="0.001"
            step="any"
            value={hours}
            disabled={disabled}
            onChange={(e) => setHours(e.target.value)}
          />
        </label>
      )}
      {mode === 'browse' && (
        <label>
          {t('qc.local.overlap_hours')}{' '}
          <input
            className={`${control} w-20`}
            type="number"
            min="0"
            step="any"
            value={overlap}
            disabled={disabled}
            onChange={(e) => setOverlap(e.target.value)}
          />
        </label>
      )}
      {['first', 'previous', 'next', 'last'].map((action) => (
        <Button
          key={action}
          size="sm"
          variant="flat"
          isDisabled={disabled || !valid}
          onPress={() => navigate(action)}
        >
          {t(`qc.local.nav_${action}`)}
        </Button>
      ))}
      {mode === 'browse' && (
        <>
          <input
            type="datetime-local"
            step="0.001"
            className={control}
            aria-label={t('qc.local.go_to_date')}
            value={toOffsetInput(date, utcOffset)}
            disabled={disabled}
            onChange={(e) =>
              setDate(fromOffsetInput(e.target.value, utcOffset))
            }
          />
          <Button
            size="sm"
            variant="flat"
            isDisabled={
              disabled || !valid || !Number.isFinite(utcTimestamp(date))
            }
            onPress={() => navigate('date')}
          >
            {t('qc.local.go_to_date')}
          </Button>
        </>
      )}
      {navigation?.focus && (
        <Button
          size="sm"
          variant="flat"
          isDisabled={disabled}
          onPress={onSelectFocus}
        >
          {t('qc.local.select_focused')}
        </Button>
      )}
      <span
        title={navigation?.range
          ?.map((value) =>
            formatObservationTime(new Date(value).toISOString(), utcOffset)
          )
          .join(' — ')}
      >
        {navigation?.mode === mode
          ? `${navigation.position} / ${navigation.total}`
          : '—'}
      </span>
    </section>
  )
}
