'use client'

import { Button } from '@heroui/button'
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/modal'
import { useTranslation } from 'react-i18next'

import type { AggregationConfiguration } from '../lib/types'

const fields = [
  'mode',
  'referenceDatastreamId',
  'minInputQuality',
  'ignoreQuality',
  'forceQuality',
  'minCoverage',
  'maxConsecutiveMissing',
  'boundaryMode',
  'label',
  'utcOffsetMinutes',
  'startTime',
  'endTime',
  'missingValues',
  'enabled',
  'initialized',
] as const

export default function AggregationDetails({
  configuration,
  streamName,
  busy,
  onDelete,
  onClose,
}: {
  configuration: AggregationConfiguration | null
  streamName: (id: number | null) => string
  busy: boolean
  onDelete: (configuration: AggregationConfiguration) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const value = (field: (typeof fields)[number]) => {
    const raw = configuration?.[field]
    if (raw == null || raw === '') return t('aggregations.notSet')
    if (field === 'referenceDatastreamId') return streamName(Number(raw))
    if (['mode', 'boundaryMode', 'label'].includes(field))
      return t(`aggregations.options.${field}.${raw}`)
    if (typeof raw === 'boolean')
      return t(raw ? 'aggregations.yes' : 'aggregations.no')
    return Array.isArray(raw)
      ? raw.join(', ') || t('aggregations.notSet')
      : String(raw)
  }
  return (
    <Modal
      isOpen={!!configuration}
      onClose={onClose}
      size="3xl"
      scrollBehavior="inside"
    >
      <ModalContent>
        <ModalHeader>
          {t('aggregations.configurationDetails', { id: configuration?.id })}
        </ModalHeader>
        <ModalBody>
          {configuration && (
            <>
              <p className="font-medium">
                {streamName(configuration.datastreamId)}
              </p>
              <p className="text-sm text-default-500">
                {t('aggregations.detailsHint')}
              </p>
              <dl className="grid grid-cols-1 gap-x-6 text-sm sm:grid-cols-2">
                {fields.map((field) => (
                  <div key={field} className="border-b border-default-100 py-2">
                    <dt className="text-default-500">
                      {t(`aggregations.fields.${field}`)}
                    </dt>
                    <dd className="mt-0.5 break-words font-medium">
                      {value(field)}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </ModalBody>
        <ModalFooter>
          {configuration && (
            <Button
              color="danger"
              variant="flat"
              isDisabled={busy}
              onPress={() => onDelete(configuration)}
            >
              {t('aggregations.delete')}
            </Button>
          )}
          <Button variant="light" onPress={onClose}>
            {t('general.close')}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}
