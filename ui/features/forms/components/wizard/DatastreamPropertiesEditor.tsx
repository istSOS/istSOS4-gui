'use client'

import type { Constraint } from '@/features/qc/lib/types'
import { Button } from '@heroui/button'
import { Checkbox } from '@heroui/checkbox'
import { Input, Textarea } from '@heroui/input'
import { Select, SelectItem } from '@heroui/select'
import { useTranslation } from 'react-i18next'

import InfoHint from './InfoHint'
import {
  AddButton,
  DeleteButton,
  fieldClassNames,
  selectProps,
} from './primitives'
import type { KeyValueItem } from './types'

import {
  MAX_CHECKS,
  constraintDefaults,
  formCheckIssue,
  metadataIssue,
  propertyValue,
  saqcParameters,
} from '../../lib/datastreamMetadata'

// Placeholder per parameter: the backend default when it is left empty.
const PLACEHOLDERS: Record<string, string> = {
  window: '6h · 30min · 1d',
}

/** Frequencies and quality checks of a Datastream's properties, as fields. */
export default function DatastreamPropertiesEditor({
  items,
  onChange,
  part,
  stored,
}: {
  items: KeyValueItem[]
  onChange: (items: KeyValueItem[]) => void
  /** Constraints as stored when the edit opened (see storedConstraints). */
  stored?: string
  /** Render only one section, so the form can place them apart. */
  part?: 'timing' | 'checks'
}) {
  const { t } = useTranslation()
  const get = (key: string) => items.find((item) => item.key.trim() === key)
  const set = (key: string, value: string, valueType?: 'json') => {
    const index = items.findIndex((item) => item.key.trim() === key)
    const next = { key, value, ...(valueType ? { valueType } : {}) }
    onChange(
      !value.trim()
        ? items.filter((_, i) => i !== index)
        : index < 0
          ? [...items, next]
          : items.map((item, i) => (i === index ? next : item))
    )
  }
  let raw: unknown
  try {
    raw = propertyValue(get('constraints'))
  } catch {
    raw = 'invalid'
  }
  const constraints = Array.isArray(raw) ? raw : raw === undefined ? [] : null
  const save = (next: unknown[]) =>
    set('constraints', next.length ? JSON.stringify(next) : '', 'json')
  const update = (index: number, key: string, value: unknown) => {
    const next = { ...(constraints![index] as Constraint) }
    if (value === undefined) delete next[key as keyof Constraint]
    else (next as Record<string, unknown>)[key] = value
    save(constraints!.map((entry, i) => (i === index ? next : entry)))
  }
  const issue = metadataIssue(items, stored)
  const label = (key: string) => t(`datastreamMetadata.parameters.${key}`)

  return (
    <div className="space-y-4 text-xs">
      {part !== 'checks' && (
        // One compact row: the two durations are short ISO strings.
        <section className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <h4 className="flex items-center gap-1 text-sm font-medium">
            {t('datastreamMetadata.timing')}
            <InfoHint title={t('datastreamMetadata.timing')}>
              {t('datastreamMetadata.timingHint')}
            </InfoHint>
          </h4>
          {(['samplingFrequency', 'acquisitionFrequency'] as const).map(
            (key) => (
              <Input
                key={key}
                size="sm"
                variant="flat"
                radius="sm"
                labelPlacement="outside-left"
                className="w-auto"
                classNames={{ ...fieldClassNames, mainWrapper: 'w-32' }}
                label={t(`datastreamMetadata.fields.${key}`)}
                value={get(key)?.value ?? ''}
                placeholder={key === 'samplingFrequency' ? 'PT10M' : 'PT12H'}
                isInvalid={issue?.key === key}
                onChange={(event) => set(key, event.target.value)}
              />
            )
          )}
        </section>
      )}

      {part !== 'timing' && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-1 text-sm font-medium">
              {t('datastreamMetadata.constraints')}
              <InfoHint title={t('datastreamMetadata.constraints')}>
                {t('datastreamMetadata.constraintsHint')}
              </InfoHint>
            </h4>
            {constraints && (
              <AddButton
                label={t('datastreamMetadata.addCheck')}
                disabled={constraints.length >= MAX_CHECKS}
                hint={t('datastreamMetadata.limitHint')}
                onClick={() =>
                  save([...constraints, constraintDefaults.flagRange])
                }
              />
            )}
          </div>

          {constraints === null ? (
            // Not a list: show the stored text so nothing is lost silently.
            <div className="space-y-2 rounded-medium border border-warning-200 bg-warning-50 p-3">
              <p className="text-warning-700">
                {t('datastreamMetadata.invalidStored')}
              </p>
              <Textarea
                size="sm"
                variant="flat"
                radius="sm"
                minRows={3}
                aria-label={t('datastreamMetadata.constraints')}
                classNames={{ ...fieldClassNames, input: 'font-mono text-xs' }}
                value={get('constraints')?.value ?? ''}
                onChange={(event) =>
                  set('constraints', event.target.value, 'json')
                }
              />
              <Button
                size="sm"
                variant="light"
                color="primary"
                onPress={() => save([])}
              >
                {t('datastreamMetadata.startOver')}
              </Button>
            </div>
          ) : constraints.length === 0 ? (
            <p className="rounded-medium border border-dashed border-default-200 p-3 text-default-500">
              {t('datastreamMetadata.noConstraints')}
            </p>
          ) : (
            <ol className="flex flex-wrap items-start gap-2">
              {constraints.map((entry, index) => {
                const constraint =
                  entry && typeof entry === 'object' && !Array.isArray(entry)
                    ? (entry as Constraint)
                    : null
                const type = constraint?.type ?? ''
                const guided =
                  !!constraint &&
                  Object.hasOwn(constraintDefaults, type) &&
                  !formCheckIssue(constraint)
                const slotIssue = issue?.slot === index + 1 ? issue : null
                const params = guided
                  ? saqcParameters[type].filter((key) => key !== 'center')
                      .length
                  : 3
                return (
                  <li
                    key={index}
                    // Width follows the parameter count, so all checks share one row.
                    style={{
                      flex: `${params} 1 ${Math.max(15, params * 6)}rem`,
                    }}
                    className={`min-w-0 rounded-medium border p-2.5 ${slotIssue ? 'border-danger-200' : 'border-default-200'}`}
                  >
                    <div className="flex items-center gap-2">
                      <Select
                        {...selectProps}
                        className="max-w-44"
                        aria-label={t('datastreamMetadata.slot', {
                          slot: index + 1,
                        })}
                        disallowEmptySelection
                        selectedKeys={[type || '?']}
                        onChange={(event) =>
                          Object.hasOwn(
                            constraintDefaults,
                            event.target.value
                          ) &&
                          save(
                            constraints.map((item, i) =>
                              i === index
                                ? constraintDefaults[event.target.value]
                                : item
                            )
                          )
                        }
                      >
                        {[
                          ...(Object.hasOwn(constraintDefaults, type)
                            ? []
                            : [
                                <SelectItem key={type || '?'}>
                                  {type ||
                                    t('datastreamMetadata.unknownFunction')}
                                </SelectItem>,
                              ]),
                          ...Object.keys(constraintDefaults).map((kind) => (
                            <SelectItem key={kind}>
                              {t(`datastreamMetadata.functions.${kind}.name`)}
                            </SelectItem>
                          )),
                        ]}
                      </Select>
                      {guided && (
                        <InfoHint
                          title={t(`datastreamMetadata.functions.${type}.name`)}
                        >
                          {t(`datastreamMetadata.functions.${type}.hint`)}
                        </InfoHint>
                      )}
                      {guided && saqcParameters[type].includes('center') && (
                        <Checkbox
                          size="sm"
                          className="ml-2"
                          classNames={{ label: 'text-xs text-default-600' }}
                          // Absent means the backend default: centered.
                          isSelected={
                            (constraint as Record<string, unknown>).center !==
                            false
                          }
                          onValueChange={(value) =>
                            update(index, 'center', value)
                          }
                        >
                          {t('datastreamMetadata.centered')}
                        </Checkbox>
                      )}
                      <div className="ml-auto flex items-center">
                        <DeleteButton
                          label={t('datastreamMetadata.removeCheck', {
                            slot: index + 1,
                          })}
                          onClick={() =>
                            save(constraints.filter((_, i) => i !== index))
                          }
                        />
                      </div>
                    </div>
                    {guided ? (
                      <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-2">
                        {saqcParameters[type]
                          .filter((key) => key !== 'center')
                          .map((key) => {
                            const value = (
                              constraint as Record<string, unknown>
                            )[key]
                            return key === 'method' ? (
                              <Select
                                key={key}
                                {...selectProps}
                                labelPlacement="outside"
                                label={label(key)}
                                placeholder={t(
                                  'datastreamMetadata.methods.standard'
                                )}
                                selectedKeys={value ? [String(value)] : []}
                                onChange={(event) =>
                                  update(
                                    index,
                                    key,
                                    event.target.value || undefined
                                  )
                                }
                              >
                                {['standard', 'modified'].map((method) => (
                                  <SelectItem key={method}>
                                    {t(`datastreamMetadata.methods.${method}`)}
                                  </SelectItem>
                                ))}
                              </Select>
                            ) : (
                              <Input
                                key={key}
                                size="sm"
                                variant="flat"
                                radius="sm"
                                labelPlacement="outside"
                                classNames={fieldClassNames}
                                label={label(key)}
                                type={key === 'window' ? 'text' : 'number'}
                                step={
                                  ['min_periods', 'min_residuals'].includes(key)
                                    ? '1'
                                    : 'any'
                                }
                                placeholder={
                                  PLACEHOLDERS[key] ??
                                  t('datastreamMetadata.noValue')
                                }
                                isInvalid={slotIssue?.parameter === key}
                                value={value == null ? '' : String(value)}
                                onChange={(event) => {
                                  const text = event.target.value
                                  update(
                                    index,
                                    key,
                                    text === ''
                                      ? undefined
                                      : key === 'window' ||
                                          !Number.isFinite(Number(text))
                                        ? // Kept as text (e.g. 1e999): validation names it.
                                          text
                                        : Number(text)
                                  )
                                }}
                              />
                            )
                          })}
                      </div>
                    ) : (
                      <div className="mt-2 space-y-1">
                        <p className="text-default-500">
                          {t('datastreamMetadata.preserved')}
                        </p>
                        <pre className="overflow-auto whitespace-pre-wrap break-words rounded-small bg-default-50 p-2 font-mono text-[11px]">
                          {JSON.stringify(entry, null, 2)}
                        </pre>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </section>
      )}

      {issue && part !== 'timing' && (
        <p role="alert" className="text-danger">
          {t(`datastreamMetadata.validation.${issue.code}`, {
            ...issue,
            parameter: issue.parameter ? label(issue.parameter) : '',
          })}
        </p>
      )}
    </div>
  )
}
