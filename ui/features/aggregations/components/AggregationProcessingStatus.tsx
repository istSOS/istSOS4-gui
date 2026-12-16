'use client'

import { Button } from '@heroui/button'
import { Chip } from '@heroui/chip'
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from '@heroui/modal'
import { useTranslation } from 'react-i18next'

import type { ProcessingStateEntry } from '../hooks/useProcessingStates'
import {
  processingErrorContext,
  processingProgress,
} from '../lib/processingState'
import type { AggregationProcessingState } from '../lib/types'

export function processingTimestamp(value?: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime())
    ? date
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d+Z$/, ' UTC')
    : value
}

const statusColor = (status: AggregationProcessingState['status']) => {
  if (status === 'running') return 'primary'
  if (status === 'success') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'partial' || status === 'interrupted') return 'warning'
  return 'default'
}

export function ProcessingStatusBadge({
  state,
}: {
  state: AggregationProcessingState
}) {
  const { t } = useTranslation()
  return (
    <Chip size="sm" variant="flat" color={statusColor(state.status)}>
      {t(`aggregations.processingState.statuses.${state.status}`)}
    </Chip>
  )
}

export default function AggregationProcessingStatus({
  entry,
  onOpen,
  configurationId,
}: {
  entry?: ProcessingStateEntry
  onOpen: () => void
  configurationId: number
}) {
  const { t } = useTranslation()
  return (
    <div className="min-w-48 space-y-1">
      <Button
        size="sm"
        variant="light"
        className="h-auto min-h-8 justify-start px-0"
        onPress={onOpen}
        aria-label={t('aggregations.processingState.detailsTitle', {
          id: configurationId,
        })}
      >
        {entry?.state ? (
          <ProcessingStatusBadge state={entry.state} />
        ) : (
          t(
            entry?.error
              ? 'aggregations.processingState.unavailable'
              : 'aggregations.processingState.loading'
          )
        )}
      </Button>
      {entry?.state && (
        <>
          <p className="text-xs text-default-600">
            {t(`aggregations.processingState.phases.${entry.state.phase}`)}
          </p>
          <p className="whitespace-nowrap text-xs text-default-500">
            {processingTimestamp(
              entry.state.lastFinishedAt ?? entry.state.lastStartedAt
            )}
          </p>
        </>
      )}
      {entry?.error && (
        <p className="text-xs text-danger">
          {t(
            entry.state
              ? 'aggregations.processingState.stale'
              : `aggregations.errors.${entry.error}`
          )}
        </p>
      )}
      {entry?.state?.lastError && !entry.error && (
        <p className="max-w-64 break-words text-xs text-default-600 line-clamp-2">
          {entry.state.lastError.message}
        </p>
      )}
    </div>
  )
}

export function AggregationProcessingDetails({
  configurationId,
  datastreamName,
  entry,
  onClose,
  onRefresh,
  refreshing,
}: {
  configurationId: number | null
  datastreamName?: string
  entry?: ProcessingStateEntry
  onClose: () => void
  onRefresh: () => void
  refreshing: boolean
}) {
  const { t } = useTranslation()
  const state = entry?.state
  const progress = processingProgress(state?.checkpoint)
  const errorContext = processingErrorContext(state?.lastError)
  return (
    <Modal
      isOpen={configurationId !== null}
      onClose={onClose}
      size="3xl"
      scrollBehavior="inside"
    >
      <ModalContent>
        <ModalHeader>
          {t('aggregations.processingState.detailsTitle', {
            id: configurationId,
          })}
        </ModalHeader>
        <ModalBody>
          <p className="font-medium">{datastreamName}</p>
          {entry?.error && (
            <div
              role="alert"
              className="rounded-lg bg-danger-50 p-3 text-sm text-danger-700"
            >
              <p>{t(`aggregations.errors.${entry.error}`)}</p>
              {state && (
                <p className="mt-1">
                  {t('aggregations.processingState.stale')}
                </p>
              )}
            </div>
          )}
          {!state ? (
            <p className="text-sm text-default-500">
              {t(
                entry?.error
                  ? 'aggregations.processingState.unavailable'
                  : 'aggregations.processingState.loading'
              )}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <ProcessingStatusBadge state={state} />
                <span className="text-sm">
                  {t(`aggregations.processingState.phases.${state.phase}`)}
                </span>
              </div>
              <p className="rounded-lg bg-default-50 p-3 text-sm text-default-600">
                {t(
                  state.phase === 'discovery'
                    ? 'aggregations.processingState.discoveryHint'
                    : 'aggregations.processingState.aggregationHint'
                )}
              </p>
              {state.status === 'running' && (
                <p className="text-sm text-default-600">
                  {t('aggregations.processingState.runningHint')}
                </p>
              )}
              <dl className="grid gap-x-6 text-sm sm:grid-cols-2">
                {(
                  [
                    'lastStartedAt',
                    'lastFinishedAt',
                    'lastSuccessfulAt',
                    'updatedAt',
                  ] as const
                ).map((field) => (
                  <div key={field} className="border-b border-default-100 py-2">
                    <dt className="text-default-500">
                      {t(`aggregations.processingState.fields.${field}`)}
                    </dt>
                    <dd className="mt-1">
                      {processingTimestamp(state[field])}
                    </dd>
                  </div>
                ))}
                <div className="border-b border-default-100 py-2">
                  <dt className="text-default-500">
                    {t(
                      'aggregations.processingState.fields.consecutiveFailures'
                    )}
                  </dt>
                  <dd className="mt-1">{state.consecutiveFailures}</dd>
                </div>
                <div className="border-b border-default-100 py-2">
                  <dt className="text-default-500">
                    {t('aggregations.processingState.fields.runId')}
                  </dt>
                  <dd className="mt-1 break-all font-mono text-xs">
                    {state.runId ?? '—'}
                  </dd>
                </div>
              </dl>
              {(progress.domainStart ||
                progress.changesThrough ||
                progress.frontiers.length > 0) && (
                <section className="space-y-3">
                  <h3 className="text-sm font-semibold">
                    {t('aggregations.processingState.progressTitle')}
                  </h3>
                  <p className="text-xs text-default-500">
                    {t('aggregations.processingState.progressHint')}
                  </p>
                  <dl className="grid gap-3 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-default-500">
                        {t('aggregations.processingState.fields.domainStart')}
                      </dt>
                      <dd className="mt-1">
                        {processingTimestamp(progress.domainStart)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-default-500">
                        {t(
                          'aggregations.processingState.fields.changesThrough'
                        )}
                      </dt>
                      <dd className="mt-1">
                        {processingTimestamp(progress.changesThrough)}
                      </dd>
                    </div>
                  </dl>
                  <p className="text-xs text-default-500">
                    {t('aggregations.processingState.watermarkHint')}
                  </p>
                  {progress.frontiers.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-default-200">
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">
                          {t('aggregations.processingState.progressTitle')}
                        </caption>
                        <thead className="bg-default-50 text-xs text-default-600">
                          <tr>
                            <th scope="col" className="px-3 py-2">
                              {t(
                                'aggregations.processingState.fields.interval'
                              )}
                            </th>
                            <th scope="col" className="px-3 py-2">
                              {t('aggregations.processingState.fields.cursor')}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {progress.frontiers.map(({ interval, cursor }) => (
                            <tr
                              key={interval}
                              className="border-t border-default-100"
                            >
                              <th scope="row" className="px-3 py-2 font-normal">
                                {t(`aggregations.intervalsLabels.${interval}`)}
                              </th>
                              <td className="whitespace-nowrap px-3 py-2">
                                {processingTimestamp(cursor)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">
                  {t('aggregations.processingState.fields.lastError')}
                </h3>
                {state.lastError ? (
                  <div className="rounded-lg bg-default-50 p-3 text-sm">
                    <p className="font-mono text-xs">{state.lastError.step}</p>
                    <p className="mt-1 whitespace-pre-wrap break-words">
                      {state.lastError.message}
                    </p>
                    {(errorContext.interval ||
                      errorContext.windowStart ||
                      errorContext.windowEnd) && (
                      <dl className="mt-3 space-y-2 text-xs">
                        {errorContext.interval && (
                          <div>
                            <dt className="text-default-500">
                              {t(
                                'aggregations.processingState.fields.interval'
                              )}
                            </dt>
                            <dd>
                              {t(
                                `aggregations.intervalsLabels.${errorContext.interval}`
                              )}
                            </dd>
                          </div>
                        )}
                        {(['windowStart', 'windowEnd'] as const).map(
                          (field) =>
                            errorContext[field] && (
                              <div key={field}>
                                <dt className="text-default-500">
                                  {t(
                                    `aggregations.processingState.fields.${field}`
                                  )}
                                </dt>
                                <dd>
                                  {processingTimestamp(errorContext[field])}
                                </dd>
                              </div>
                            )
                        )}
                      </dl>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-default-500">
                    {t('aggregations.processingState.noError')}
                  </p>
                )}
              </section>
              <details className="rounded-lg border border-default-200 p-3">
                <summary className="cursor-pointer text-sm font-medium">
                  {t('aggregations.processingState.fields.checkpoint')}
                </summary>
                <p className="mt-2 text-xs text-default-500">
                  {t('aggregations.processingState.checkpointHint')}
                </p>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">
                  {state.checkpoint === null
                    ? t('aggregations.processingState.noCheckpoint')
                    : JSON.stringify(state.checkpoint, null, 2)}
                </pre>
              </details>
            </>
          )}
          <p className="text-xs text-default-500">
            {t('aggregations.processingState.fetchedAt', {
              time: processingTimestamp(entry?.fetchedAt),
            })}
          </p>
        </ModalBody>
        <ModalFooter>
          <Button variant="bordered" isLoading={refreshing} onPress={onRefresh}>
            {t('aggregations.processingState.refresh')}
          </Button>
          <Button variant="light" onPress={onClose}>
            {t('general.close')}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}
