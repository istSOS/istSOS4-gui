'use client'

import { useTranslation } from 'react-i18next'

import type { DatastreamFormData } from './types'
import type { ExistingOptionsMap } from './utils'

import { propertyValue } from '../../lib/datastreamMetadata'

export default function DatastreamSummary({
  data,
  source,
  options,
}: {
  data: DatastreamFormData
  source: string
  options: ExistingOptionsMap
}) {
  const { t } = useTranslation()
  const read = (key: string) => {
    try {
      return propertyValue(data.properties.find((item) => item.key === key))
    } catch {
      return undefined
    }
  }
  const checks = read('constraints')
  const fields = [
    [t('datastreams.name'), data.name],
    [t('wizard.data_source'), source],
    ...(['thing', 'sensor', 'observedProperty'] as const).map((entity) => [
      t(`datastreamFlow.entities.${entity}`),
      options[entity].find((option) => option.value === data[`${entity}Id`])
        ?.label ?? data[`${entity}Id`],
    ]),
    [
      t('datastreams.unit_of_measurement'),
      data.unitOfMeasurement
        .filter((item) => ['name', 'symbol'].includes(item.key))
        .map((item) => item.value)
        .filter(Boolean)
        .join(' · '),
    ],
    [
      t('datastreamMetadata.fields.samplingFrequency'),
      read('samplingFrequency'),
    ],
    [
      t('datastreamMetadata.fields.acquisitionFrequency'),
      read('acquisitionFrequency'),
    ],
    [
      t('datastreamFlow.quality'),
      Array.isArray(checks)
        ? checks
            .map((check, index) => `${index + 1}. ${check?.type ?? '—'}`)
            .join(' · ')
        : '—',
    ],
  ]
  return (
    <dl className="grid gap-x-6 text-sm sm:grid-cols-2">
      {fields.map(([label, value]) => (
        <div key={String(label)} className="border-b border-default-100 py-3">
          <dt className="text-default-500">{String(label)}</dt>
          <dd className="mt-1 break-words font-medium">
            {value == null || value === '' ? '—' : String(value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}
