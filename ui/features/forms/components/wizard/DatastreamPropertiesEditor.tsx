'use client'

import { checkIssue } from '@/features/qc/lib/checks'
import type { Constraint } from '@/features/qc/lib/types'
import { Button } from '@heroui/button'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import InfoHint from './InfoHint'
import type { DatastreamFormData, KeyValueItem } from './types'

import {
  constraintsSignature,
  managedProperties,
  metadataIssue,
  propertyValue,
  saqcDefaults,
  saqcParameters,
  streamingChecks,
} from '../../lib/datastreamMetadata'

const control =
  'w-full rounded-lg border border-default-300 bg-content1 px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20'

export default function DatastreamPropertiesEditor({
  data,
  onChange,
  section = 'all',
}: {
  data: DatastreamFormData
  section?: 'all' | 'processing' | 'quality' | 'custom'
  onChange: (data: DatastreamFormData) => void
}) {
  const { t } = useTranslation()
  const [newFunction, setNewFunction] = useState('flagRange')
  const [reservedKey, setReservedKey] = useState('')
  const items = data.properties
  const get = (key: string) => items.find((item) => item.key.trim() === key)
  const change = (next: KeyValueItem[]) =>
    onChange({
      ...data,
      properties: next,
      constraintsReviewed:
        constraintsSignature(next) === constraintsSignature(items)
          ? data.constraintsReviewed
          : false,
    })
  const set = (
    key: string,
    value: string,
    valueType: 'text' | 'json' = 'text'
  ) =>
    change([
      ...items.filter((item) => item.key.trim() !== key),
      ...(value.trim() ? [{ key, value, valueType }] : []),
    ])
  let rawConstraints: unknown
  try {
    rawConstraints = propertyValue(get('constraints'))
  } catch {
    rawConstraints = 'invalid'
  }
  const constraints = Array.isArray(rawConstraints)
    ? rawConstraints
    : rawConstraints === undefined
      ? []
      : null
  const saveConstraints = (next: unknown[]) =>
    set('constraints', JSON.stringify(next), 'json')
  const custom = items.filter(
    (item) => !managedProperties.includes(item.key.trim())
  )
  const saveCustom = (next: KeyValueItem[]) =>
    change([
      ...items.filter((item) => managedProperties.includes(item.key.trim())),
      ...next,
    ])
  const issue = metadataIssue(
    items,
    data.originalConstraints,
    data.constraintsReviewed
  )
  const layoutChanged =
    data.originalConstraints !== undefined &&
    constraintsSignature(items) !== data.originalConstraints
  const move = (index: number, delta: number) => {
    const next = [...constraints]
    ;[next[index], next[index + delta]] = [next[index + delta], next[index]]
    saveConstraints(next)
  }
  const updateConstraint = (index: number, field: string, value: unknown) => {
    const next = { ...constraints[index] }
    if (value === undefined) delete next[field]
    else next[field] = value
    saveConstraints(constraints.map((entry, i) => (i === index ? next : entry)))
  }
  return (
    <div className="space-y-5">
      {(section === 'all' || section === 'processing') && (
        <fieldset className="space-y-4 rounded-xl border border-default-200 p-4">
          <legend className="px-1 font-semibold">
            {t('datastreamMetadata.timing')}{' '}
            <InfoHint title={t('datastreamMetadata.timing')}>
              {t('datastreamMetadata.timingHint')}
            </InfoHint>
          </legend>

          <div className="grid gap-5 md:grid-cols-2">
            {['samplingFrequency', 'acquisitionFrequency'].map((key) => (
              <div key={key} className="space-y-1.5 text-sm">
                <span className="flex items-center gap-1 font-medium">
                  {t(`datastreamMetadata.fields.${key}`)}
                  <InfoHint title={t(`datastreamMetadata.fields.${key}`)}>
                    {t(`datastreamMetadata.hints.${key}`)}
                  </InfoHint>
                </span>
                <input
                  className={control}
                  aria-label={t(`datastreamMetadata.fields.${key}`)}
                  value={get(key)?.value ?? ''}
                  placeholder={key === 'samplingFrequency' ? 'PT10M' : 'PT1H'}
                  onChange={(event) => set(key, event.target.value)}
                  aria-invalid={issue?.key === key}
                />
              </div>
            ))}
          </div>
          <div className="block space-y-1.5 text-sm">
            <span className="flex items-center gap-1 font-medium">
              {t('datastreamMetadata.fields.calculationMethod')}
              <InfoHint
                title={t('datastreamMetadata.fields.calculationMethod')}
              >
                {t('datastreamMetadata.hints.calculationMethod')}
              </InfoHint>
            </span>
            <textarea
              className={control}
              rows={2}
              aria-label={t('datastreamMetadata.fields.calculationMethod')}
              value={get('calculationMethod')?.value ?? ''}
              onChange={(event) => set('calculationMethod', event.target.value)}
            />
          </div>
        </fieldset>
      )}
      {(section === 'all' || section === 'quality') && (
        <section
          className="space-y-4 rounded-xl border border-default-200 p-4"
          aria-label={t('datastreamMetadata.constraints')}
        >
          <div>
            <h3 className="flex items-center gap-1 font-semibold">
              {t('datastreamMetadata.constraints')}
              <InfoHint title={t('datastreamMetadata.constraints')}>
                {t('datastreamMetadata.constraintsHint')}
              </InfoHint>
            </h3>
          </div>
          {constraints === null ? (
            <div className="space-y-3">
              <div className="flex items-center gap-1 text-sm text-warning-700">
                {t('datastreamFlow.storedDefinition')}
                <InfoHint title={t('datastreamFlow.storedDefinition')}>
                  {t('datastreamMetadata.legacyConstraints')}
                </InfoHint>
              </div>
              <label className="block text-sm">
                {t('datastreamMetadata.rawDefinition')}
                <textarea
                  className={`${control} mt-1 font-mono`}
                  rows={4}
                  value={get('constraints')?.value ?? ''}
                  onChange={(event) =>
                    set('constraints', event.target.value, 'json')
                  }
                />
              </label>
              <Button
                size="sm"
                variant="flat"
                onPress={() => saveConstraints([])}
              >
                {t('datastreamMetadata.startGuided')}
              </Button>
            </div>
          ) : (
            <>
              {constraints.length === 0 && (
                <p className="text-sm text-default-500">
                  {t('datastreamMetadata.noConstraints')}
                </p>
              )}
              {constraints.map((raw, index) => {
                const constraint =
                  raw && typeof raw === 'object' && !Array.isArray(raw)
                    ? (raw as Constraint)
                    : null
                const type =
                  typeof constraint?.type === 'string' ? constraint.type : ''
                const guided = constraint && !checkIssue(constraint)
                return (
                  <div
                    key={index}
                    className="space-y-3 rounded-lg bg-default-50 p-4"
                  >
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <label className="min-w-48 flex-1 text-sm">
                        <span className="mb-1 block font-medium">
                          {t('datastreamMetadata.slot', { slot: index + 1 })}
                        </span>
                        <select
                          className={control}
                          value={type}
                          onChange={(event) =>
                            saveConstraints(
                              constraints.map((entry, i) =>
                                i === index
                                  ? { ...saqcDefaults[event.target.value] }
                                  : entry
                              )
                            )
                          }
                        >
                          {!Object.hasOwn(saqcDefaults, type) && (
                            <option value={type}>
                              {type || t('datastreamMetadata.unknownFunction')}
                            </option>
                          )}
                          {Object.keys(saqcDefaults).map((kind) => (
                            <option key={kind} value={kind}>
                              {kind} —{' '}
                              {t(`datastreamMetadata.functions.${kind}.name`)}
                              {!streamingChecks.includes(kind) &&
                                ` (${t('datastreamMetadata.manualOnly')})`}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="light"
                          isDisabled={index === 0}
                          onPress={() => move(index, -1)}
                          aria-label={t('datastreamMetadata.moveUp', {
                            slot: index + 1,
                          })}
                        >
                          ↑
                        </Button>
                        <Button
                          size="sm"
                          variant="light"
                          isDisabled={index === constraints.length - 1}
                          onPress={() => move(index, 1)}
                          aria-label={t('datastreamMetadata.moveDown', {
                            slot: index + 1,
                          })}
                        >
                          ↓
                        </Button>
                        <Button
                          size="sm"
                          variant="light"
                          color="danger"
                          onPress={() =>
                            saveConstraints(
                              constraints.filter((_, i) => i !== index)
                            )
                          }
                          aria-label={t('datastreamMetadata.removeCheck', {
                            slot: index + 1,
                          })}
                        >
                          {t('general.delete')}
                        </Button>
                      </div>
                    </div>
                    {guided ? (
                      <>
                        <div className="flex items-center gap-1 text-xs text-default-500">
                          {t(`datastreamMetadata.functions.${type}.name`)}
                          <InfoHint title={type}>
                            {t(`datastreamMetadata.functions.${type}.hint`)}
                            {!streamingChecks.includes(type) && (
                              <p>
                                {t('datastreamMetadata.streamingUnsupported')}
                              </p>
                            )}
                            {type === 'flagZScore' && (
                              <p>{t('datastreamMetadata.centerFalse')}</p>
                            )}
                          </InfoHint>
                        </div>

                        <div className="grid items-start gap-4 sm:grid-cols-2">
                          {saqcParameters[type]
                            .filter((key) => key !== 'center')
                            .map((key) => (
                              <div key={key} className="space-y-1 text-sm">
                                <span className="flex items-center gap-1 font-medium">
                                  {t(`datastreamMetadata.parameters.${key}`)}
                                  {[
                                    'window',
                                    'min_periods',
                                    'min_residuals',
                                  ].includes(key) && (
                                    <InfoHint
                                      title={t(
                                        `datastreamMetadata.parameters.${key}`
                                      )}
                                    >
                                      {t(`datastreamMetadata.hints.${key}`)}
                                    </InfoHint>
                                  )}
                                </span>
                                {key === 'method' ? (
                                  <select
                                    className={control}
                                    aria-label={t(
                                      `datastreamMetadata.parameters.${key}`
                                    )}
                                    value={String(constraint[key] ?? '')}
                                    onChange={(event) =>
                                      updateConstraint(
                                        index,
                                        key,
                                        event.target.value || undefined
                                      )
                                    }
                                  >
                                    <option value="">
                                      {t('datastreamMetadata.backendDefault')}
                                    </option>
                                    <option value="standard">
                                      {t('datastreamMetadata.standard')}
                                    </option>
                                    <option value="modified">
                                      {t('datastreamMetadata.modified')}
                                    </option>
                                  </select>
                                ) : (
                                  <input
                                    className={control}
                                    aria-label={t(
                                      `datastreamMetadata.parameters.${key}`
                                    )}
                                    type={key === 'window' ? 'text' : 'number'}
                                    required={
                                      (key === 'thresh' &&
                                        type === 'flagConstants') ||
                                      (key === 'window' &&
                                        [
                                          'flagConstants',
                                          'flagJumps',
                                          'flagByVariance',
                                        ].includes(type))
                                    }
                                    step={
                                      [
                                        'min_periods',
                                        'maxna',
                                        'maxna_group',
                                      ].includes(key)
                                        ? '1'
                                        : 'any'
                                    }
                                    placeholder={
                                      key === 'window'
                                        ? '3h / 30min'
                                        : type === 'flagConstants' &&
                                            key === 'thresh'
                                          ? t(
                                              'datastreamMetadata.requiredValue'
                                            )
                                          : t(
                                              'datastreamMetadata.backendDefault'
                                            )
                                    }
                                    value={
                                      constraint[key] == null
                                        ? ''
                                        : String(constraint[key])
                                    }
                                    onChange={(event) =>
                                      updateConstraint(
                                        index,
                                        key,
                                        event.target.value === ''
                                          ? undefined
                                          : key === 'window'
                                            ? event.target.value
                                            : Number.isFinite(
                                                  Number(event.target.value)
                                                )
                                              ? Number(event.target.value)
                                              : event.target.value
                                      )
                                    }
                                  />
                                )}
                              </div>
                            ))}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center gap-1 text-sm text-warning-700">
                          {t('datastreamFlow.preserved')}
                          <InfoHint title={t('datastreamFlow.preserved')}>
                            {t('datastreamMetadata.unsupported')}
                          </InfoHint>
                        </div>
                        <details className="text-sm">
                          <summary className="cursor-pointer">
                            {t('datastreamMetadata.rawDefinition')}
                          </summary>
                          <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words text-xs">
                            {JSON.stringify(raw, null, 2)}
                          </pre>
                        </details>
                        {Object.hasOwn(saqcDefaults, type) && (
                          <Button
                            size="sm"
                            variant="bordered"
                            onPress={() =>
                              saveConstraints(
                                constraints.map((entry, i) =>
                                  i === index
                                    ? { ...saqcDefaults[type] }
                                    : entry
                                )
                              )
                            }
                          >
                            {t('datastreamMetadata.useGuided')}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-56 flex-1 text-sm">
                  <span className="mb-1 block">
                    {t('datastreamMetadata.addFunction')}
                  </span>
                  <select
                    className={control}
                    value={newFunction}
                    onChange={(event) => setNewFunction(event.target.value)}
                  >
                    {Object.keys(saqcDefaults).map((kind) => (
                      <option key={kind} value={kind}>
                        {kind} —{' '}
                        {t(`datastreamMetadata.functions.${kind}.name`)}
                        {!streamingChecks.includes(kind) &&
                          ` (${t('datastreamMetadata.manualOnly')})`}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  size="sm"
                  color="primary"
                  variant="flat"
                  isDisabled={constraints.length >= 4}
                  onPress={() =>
                    saveConstraints([
                      ...constraints,
                      { ...saqcDefaults[newFunction] },
                    ])
                  }
                >
                  {t('datastreamMetadata.addCheck')}
                </Button>
              </div>
              <details className="text-sm">
                <summary className="cursor-pointer">
                  {t('datastreamMetadata.jsonPreview')}
                </summary>
                <pre className="mt-2 overflow-auto whitespace-pre-wrap break-words text-xs">
                  {JSON.stringify(constraints, null, 2)}
                </pre>
              </details>
            </>
          )}
          {layoutChanged && (
            <div className="flex items-center gap-2 rounded-lg bg-warning-50 p-3 text-sm text-warning-800">
              <label className="flex items-center gap-2">
                <input
                  className="mt-1"
                  type="checkbox"
                  checked={data.constraintsReviewed ?? false}
                  onChange={(event) =>
                    onChange({
                      ...data,
                      constraintsReviewed: event.target.checked,
                    })
                  }
                />
                <span>{t('datastreamFlow.reviewQc')}</span>
              </label>
              <InfoHint title={t('datastreamFlow.reviewQc')}>
                {t('datastreamMetadata.review')}
              </InfoHint>
            </div>
          )}
        </section>
      )}
      {(section === 'all' || section === 'custom') && (
        <section
          className="space-y-3 rounded-xl border border-default-200 p-3 sm:p-4"
          aria-label={t('datastreamMetadata.custom')}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {section === 'all' && (
                <h3 className="font-semibold">
                  {t('datastreamMetadata.custom')}
                </h3>
              )}
              <InfoHint title={t('datastreamMetadata.custom')}>
                {t('datastreamMetadata.customHint')}
              </InfoHint>
            </div>
            <Button
              size="sm"
              variant="bordered"
              onPress={() =>
                saveCustom([
                  ...custom,
                  { key: '', value: '', valueType: 'text' },
                ])
              }
            >
              {t('datastreamMetadata.addProperty')}
            </Button>
          </div>
          {custom.map((item, index) => (
            <div
              key={index}
              className="grid gap-2 border-b border-default-100 pb-3 sm:grid-cols-[minmax(0,1fr)_6rem_minmax(0,2fr)_auto]"
            >
              <label className="text-sm">
                {t('general.property_key')}
                <input
                  className={`${control} mt-1`}
                  value={item.key}
                  onChange={(event) => {
                    const key = event.target.value
                    if (managedProperties.includes(key.trim())) {
                      setReservedKey(key.trim())
                      return
                    }
                    setReservedKey('')
                    saveCustom(
                      custom.map((entry, i) =>
                        i === index ? { ...entry, key } : entry
                      )
                    )
                  }}
                />
              </label>
              <label className="text-sm">
                {t('datastreamMetadata.valueType')}
                <select
                  className={`${control} mt-1`}
                  value={item.valueType ?? 'text'}
                  onChange={(event) =>
                    saveCustom(
                      custom.map((entry, i) =>
                        i === index
                          ? {
                              ...entry,
                              valueType: event.target.value as 'text' | 'json',
                            }
                          : entry
                      )
                    )
                  }
                >
                  <option value="text">{t('datastreamMetadata.text')}</option>
                  <option value="json">JSON</option>
                </select>
              </label>
              <label className="text-sm">
                {t('general.property_value')}
                <textarea
                  className={`${control} mt-1 ${item.valueType === 'json' ? 'font-mono' : ''}`}
                  rows={item.valueType === 'json' ? 3 : 1}
                  value={item.value}
                  onChange={(event) =>
                    saveCustom(
                      custom.map((entry, i) =>
                        i === index
                          ? { ...entry, value: event.target.value }
                          : entry
                      )
                    )
                  }
                />
              </label>
              <Button
                size="sm"
                variant="light"
                color="danger"
                className="self-end"
                onPress={() => saveCustom(custom.filter((_, i) => i !== index))}
              >
                {t('general.delete')}
              </Button>
            </div>
          ))}
          {reservedKey && (
            <p role="alert" className="text-sm text-danger">
              {t('datastreamMetadata.managedKey', { key: reservedKey })}
            </p>
          )}
        </section>
      )}
      {issue && (
        <p role="alert" className="text-sm text-danger">
          {t(`datastreamMetadata.validation.${issue.code}`, issue)}
        </p>
      )}
    </div>
  )
}
