'use client'

import { Button } from '@heroui/button'
import { Input } from '@heroui/input'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import AggregationDatastreamPicker from './AggregationDatastreamPicker'

import {
  AggregationFormError,
  buildAggregationPayload,
  initialAggregationForm,
} from '../lib/form'
import type { AggregationFormValues } from '../lib/form'
import { aggregationModes, boundaryModes, labelModes } from '../lib/types'
import type { AggregationCreate, AggregationDatastream } from '../lib/types'

export const aggregationControl =
  'w-full rounded-lg border border-default-300 bg-content1 px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-50'

export default function AggregationForm({
  streams,
  configured,
  busy,
  onCreate,
  onCancel,
}: {
  streams: AggregationDatastream[]
  // Datastreams that already have a configuration (one per Datastream).
  configured: Set<string>
  busy: boolean
  onCreate: (payload: AggregationCreate) => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const [form, setForm] = useState<AggregationFormValues>(
    initialAggregationForm
  )
  const [error, setError] = useState<AggregationFormError | null>(null)
  const event = form.mode === 'event'
  const update = <K extends keyof AggregationFormValues>(
    field: K,
    value: AggregationFormValues[K]
  ) => {
    setForm((previous) => ({ ...previous, [field]: value }))
    setError(null)
  }
  const fieldLabel = (field: string) => t(`aggregations.fields.${field}`)
  const input = (
    field: keyof AggregationFormValues,
    options: {
      type?: 'text' | 'number'
      hint?: string
      placeholder?: string
      required?: boolean
    } = {}
  ) => (
    <Input
      key={field}
      label={fieldLabel(field)}
      labelPlacement="outside"
      variant="bordered"
      value={String(form[field])}
      type={options.type ?? 'text'}
      step={options.type === 'number' ? 'any' : undefined}
      placeholder={options.placeholder ?? ' '}
      description={
        options.hint ? t(`aggregations.hints.${options.hint}`) : undefined
      }
      isRequired={options.required}
      isDisabled={busy}
      isInvalid={error?.field === field}
      onValueChange={(value) => update(field, value)}
    />
  )
  const select = (
    field: 'mode' | 'boundaryMode' | 'label',
    values: readonly string[],
    hint?: string
  ) => (
    <label className="flex flex-col gap-1.5 text-sm">
      <span>{fieldLabel(field)}</span>
      <select
        className={aggregationControl}
        value={form[field]}
        disabled={busy}
        onChange={(event) =>
          update(
            field,
            event.target.value as AggregationFormValues[typeof field]
          )
        }
      >
        {values.map((value) => (
          <option key={value} value={value}>
            {t(`aggregations.options.${field}.${value}`)}
          </option>
        ))}
      </select>
      {hint && (
        <span className="text-xs text-default-500">
          {t(`aggregations.hints.${hint}`)}
        </span>
      )}
    </label>
  )
  const check = (field: 'ignoreQuality' | 'enabled', hint: string) => (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 accent-[var(--color-primary)]"
        checked={form[field]}
        disabled={busy}
        onChange={(event) => update(field, event.target.checked)}
      />
      <span>
        {fieldLabel(field)}
        <span className="mt-1 block text-xs text-default-500">
          {t(`aggregations.hints.${hint}`)}
        </span>
      </span>
    </label>
  )

  return (
    <form
      className="space-y-6 rounded-xl border border-default-200 bg-content1 p-5 shadow-sm sm:p-6"
      aria-label={t('aggregations.newConfiguration')}
      onSubmit={(submit) => {
        submit.preventDefault()
        if (busy) return
        try {
          if (configured.has(form.datastreamId))
            throw new AggregationFormError('configured', 'datastreamId')
          onCreate(buildAggregationPayload(form, streams))
        } catch (problem) {
          if (problem instanceof AggregationFormError) setError(problem)
          else throw problem
        }
      }}
    >
      <div>
        <h2 className="text-xl font-semibold">
          {t('aggregations.newConfiguration')}
        </h2>
        <p className="mt-1 text-sm text-default-500">
          {t('aggregations.createHint')}
        </p>
      </div>
      <fieldset className="space-y-5" disabled={busy}>
        <legend className="mb-3 font-semibold">
          {t('aggregations.series')}
        </legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <AggregationDatastreamPicker
            label={fieldLabel('datastreamId')}
            streams={streams}
            value={form.datastreamId}
            onChange={(id) => update('datastreamId', id)}
            busy={busy}
            invalid={error?.field === 'datastreamId'}
          />
          {select('mode', aggregationModes, event ? 'event' : 'sampled')}
        </div>
        {event && (
          <AggregationDatastreamPicker
            label={fieldLabel('referenceDatastreamId')}
            description={t('aggregations.hints.reference')}
            streams={streams}
            value={form.referenceDatastreamId}
            onChange={(id) => update('referenceDatastreamId', id)}
            busy={busy}
            invalid={error?.field === 'referenceDatastreamId'}
          />
        )}
      </fieldset>
      <fieldset
        className="space-y-4 rounded-lg bg-default-50 p-4"
        disabled={busy}
      >
        <legend className="px-1 font-semibold">
          {t('aggregations.quality')}
        </legend>
        <div className="grid gap-5 sm:grid-cols-2">
          {input('minInputQuality', {
            type: 'number',
            required: true,
            hint: 'minInputQuality',
          })}
          {input('forceQuality', { type: 'number', hint: 'forceQuality' })}
        </div>
        {check('ignoreQuality', 'ignoreQuality')}
      </fieldset>
      {!event && (
        <fieldset
          className="space-y-4 rounded-lg bg-default-50 p-4"
          disabled={busy}
        >
          <legend className="px-1 font-semibold">
            {t('aggregations.completeness')}
          </legend>
          <p className="text-sm text-default-600">
            {t('aggregations.hints.completeness')}
          </p>
          <div className="grid gap-5 sm:grid-cols-2">
            {input('minCoverage', {
              type: 'number',
              placeholder: '0.8',
              hint: 'minCoverage',
            })}
            {input('maxConsecutiveMissing', {
              type: 'number',
              hint: 'maxConsecutiveMissing',
            })}
          </div>
        </fieldset>
      )}
      <details className="rounded-lg border border-default-200 p-4">
        <summary className="cursor-pointer font-semibold">
          {t('aggregations.advanced')}
        </summary>
        <fieldset className="mt-5 space-y-5" disabled={busy}>
          <div className="grid gap-5 sm:grid-cols-3">
            {select('boundaryMode', boundaryModes)}
            {select('label', labelModes, 'label')}
            {input('utcOffsetMinutes', {
              type: 'number',
              required: true,
              hint: 'utcOffsetMinutes',
            })}
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            {input('startTime', {
              placeholder: '2025-01-01T00:00:00+01:00',
              hint: 'startTime',
            })}
            {input('endTime', {
              placeholder: '2026-01-01T00:00:00+01:00',
              hint: 'endTime',
            })}
          </div>
          {input('missingValues', {
            placeholder: '-999.9',
            hint: 'missingValues',
          })}
        </fieldset>
      </details>
      {check('enabled', 'enabled')}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {t(`aggregations.validation.${error.code}`, {
            field: fieldLabel(error.field),
          })}
        </p>
      )}
      <div className="flex justify-end gap-2 border-t border-default-200 pt-4">
        <Button variant="light" onPress={onCancel} isDisabled={busy}>
          {t('general.cancel')}
        </Button>
        <Button type="submit" color="primary" isLoading={busy}>
          {t('aggregations.create')}
        </Button>
      </div>
    </form>
  )
}
