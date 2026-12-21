'use client'

import { Button } from '@heroui/button'
import { Chip } from '@heroui/chip'
import { Input } from '@heroui/input'
import { Spinner } from '@heroui/spinner'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import NextLink from 'next/link'

import { siteConfig } from '@/config/site'

import { useAuth } from '@/context/AuthContext'

import { getDataSourceToken } from '@/lib/dataSourceTokens'

import AggregationDetails from './AggregationDetails'
import AggregationForm, { aggregationControl } from './AggregationForm'

import { canManageAggregations } from '../lib/access'
import { AggregationRequestError, aggregationRequest } from '../lib/client'
import type {
  AggregationConfiguration,
  AggregationCreate,
  AggregationDatastream,
  AggregationSource,
} from '../lib/types'

type Mutation =
  | { kind: 'create'; payload: AggregationCreate }
  | { kind: 'toggle' | 'delete'; configuration: AggregationConfiguration }

function AggregationWorkspace({
  source,
  token,
  onBusyChange,
}: {
  source: AggregationSource
  token: string | null
  onBusyChange: (busy: boolean) => void
}) {
  const { t } = useTranslation()
  const [configurations, setConfigurations] = useState<
    AggregationConfiguration[] | null
  >(null)
  const [streams, setStreams] = useState<AggregationDatastream[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<AggregationRequestError | null>(null)
  const [success, setSuccess] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [creating, setCreating] = useState(false)
  const [mutation, setMutation] = useState<number | 'create' | null>(null)
  const [detailId, setDetailId] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const alive = useRef(true)
  const mutationAbort = useRef<AbortController | null>(null)
  const listAbort = useRef<AbortController | null>(null)
  const mutationLock = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      mutationAbort.current?.abort()
    }
  }, [])
  useEffect(() => {
    onBusyChange(mutation !== null)
    return () => onBusyChange(false)
  }, [mutation, onBusyChange])

  useEffect(() => {
    const controller = new AbortController()
    listAbort.current = controller
    setLoading(true)
    setError(null)
    aggregationRequest(source.id, token, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setConfigurations(data.configurations)
        setStreams(data.datastreams)
      })
      .catch((problem) => {
        if (!controller.signal.aborted) setError(problem)
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [source.id, token, refresh])

  const names = new Map(
    streams.map((stream) => [
      stream.id,
      stream.thing ? `${stream.thing} / ${stream.name}` : stream.name,
    ])
  )
  const streamName = (id: number | null) =>
    id == null ? '—' : (names.get(String(id)) ?? `#${id}`)

  const mutate = async (change: Mutation) => {
    if (mutationLock.current) return
    if (
      change.kind === 'delete' &&
      !window.confirm(
        t('aggregations.confirmDelete', {
          name: streamName(change.configuration.datastreamId),
        })
      )
    )
      return
    mutationLock.current = true
    listAbort.current?.abort()
    setLoading(false)
    setMutation(change.kind === 'create' ? 'create' : change.configuration.id)
    setError(null)
    setSuccess('')
    const controller = new AbortController()
    mutationAbort.current = controller
    try {
      const data = await aggregationRequest(source.id, token, {
        method:
          change.kind === 'create'
            ? 'POST'
            : change.kind === 'toggle'
              ? 'PATCH'
              : 'DELETE',
        body:
          change.kind === 'create'
            ? { configuration: change.payload }
            : change.kind === 'toggle'
              ? {
                  id: change.configuration.id,
                  enabled: !change.configuration.enabled,
                }
              : { id: change.configuration.id },
        signal: controller.signal,
      })
      if (!alive.current) return
      if (change.kind === 'delete') {
        setDetailId(null)
        setConfigurations((previous) =>
          (previous ?? []).filter((item) => item.id !== change.configuration.id)
        )
        setSuccess('deleted')
      } else {
        setConfigurations((previous) =>
          [
            ...(previous ?? []).filter(
              (item) => item.id !== data.configuration.id
            ),
            data.configuration,
          ].sort((a, b) => a.id - b.id)
        )
        if (change.kind === 'create') setCreating(false)
        setSuccess(
          change.kind === 'create'
            ? 'created'
            : data.configuration.enabled
              ? 'enabled'
              : 'disabled'
        )
      }
      setRefresh((value) => value + 1)
    } catch (problem) {
      if (alive.current && !controller.signal.aborted)
        setError(problem as AggregationRequestError)
    } finally {
      mutationLock.current = false
      if (alive.current) setMutation(null)
    }
  }
  const busy = mutation !== null
  const filtered = (configurations ?? []).filter(
    (item) =>
      `${item.id} ${streamName(item.datastreamId)} ${streamName(item.referenceDatastreamId)}`
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (filter === 'all' ||
        (filter === 'enabled'
          ? item.enabled
          : filter === 'disabled'
            ? !item.enabled
            : !item.initialized))
  )
  const pending = (configurations ?? []).filter(
    (item) => !item.initialized
  ).length

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2 text-sm">
          <Chip variant="flat">
            {t('aggregations.configurationCount', {
              count: configurations?.length ?? 0,
            })}
          </Chip>
          <Chip variant="flat" color="success">
            {t('aggregations.enabledCount', {
              count: configurations?.filter((item) => item.enabled).length ?? 0,
            })}
          </Chip>
          {!!pending && (
            <Chip variant="flat" color="warning">
              {t('aggregations.pendingCount', { count: pending })}
            </Chip>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="bordered"
            isDisabled={busy || loading}
            onPress={() => setRefresh((value) => value + 1)}
          >
            {t('aggregations.refresh')}
          </Button>
          <Button
            size="sm"
            color="primary"
            isDisabled={busy || configurations === null || creating || loading}
            onPress={() => {
              setCreating(true)
              setSuccess('')
            }}
          >
            {t('aggregations.newConfiguration')}
          </Button>
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger-200 bg-danger-50 p-4 text-sm text-danger-700"
        >
          <p>{t(`aggregations.errors.${error.code ?? 'request'}`)}</p>
          {error.detail && <p className="mt-1">{error.detail}</p>}
          {error.code === 'access' && (
            <NextLink
              className="mt-2 inline-block underline"
              href="/data-sources"
            >
              {t('aggregations.manageLogins')}
            </NextLink>
          )}
          {configurations !== null && (
            <p className="mt-1">{t('aggregations.hints.refreshAfterError')}</p>
          )}
        </div>
      )}
      {success && (
        <p
          role="status"
          className="rounded-lg bg-success-50 p-3 text-sm text-success-700"
        >
          {t(`aggregations.messages.${success}`)}
        </p>
      )}
      {creating &&
        (streams.length ? (
          <AggregationForm
            streams={streams}
            configured={
              new Set(
                (configurations ?? []).map((item) => String(item.datastreamId))
              )
            }
            busy={busy}
            onCreate={(payload) => void mutate({ kind: 'create', payload })}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <div className="rounded-xl border border-default-200 bg-content1 p-5">
            <p className="mb-3 text-sm">{t('aggregations.noDatastreams')}</p>
            <Button onPress={() => setCreating(false)}>
              {t('general.close')}
            </Button>
          </div>
        ))}
      <section
        className="overflow-hidden rounded-xl border border-default-200 bg-content1 shadow-sm"
        aria-label={t('aggregations.configurations')}
        aria-busy={loading}
      >
        <div className="flex flex-wrap items-end gap-3 border-b border-default-200 p-4">
          <Input
            className="max-w-sm"
            aria-label={t('aggregations.search')}
            placeholder={t('aggregations.search')}
            value={search}
            onValueChange={setSearch}
            isClearable
          />
          <label className="text-sm">
            <span className="sr-only">{t('aggregations.filter')}</span>
            <select
              className={aggregationControl}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            >
              {['all', 'enabled', 'disabled', 'pending'].map((value) => (
                <option key={value} value={value}>
                  {t(`aggregations.filters.${value}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {loading && (
          <div className="p-5">
            <Spinner size="sm" label={t('aggregations.loading')} />
          </div>
        )}
        {configurations !== null && (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">
                  {t('aggregations.configurations')}
                </caption>
                <thead className="bg-default-50 text-xs text-default-600">
                  <tr>
                    {[
                      'datastream',
                      'modeColumn',
                      'qualityColumn',
                      'status',
                      'actions',
                    ].map((column) => (
                      <th
                        key={column}
                        scope="col"
                        className="px-4 py-3 font-medium"
                      >
                        {t(`aggregations.columns.${column}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-default-100">
                  {filtered.map((item) => (
                    <tr key={item.id} className="align-top hover:bg-default-50">
                      <th
                        scope="row"
                        className="min-w-48 px-4 py-4 font-normal"
                      >
                        <span className="block font-medium">
                          {streamName(item.datastreamId)}
                        </span>
                        <span className="mt-1 block text-xs text-default-400">
                          #{item.id}
                        </span>
                      </th>
                      <td className="px-4 py-4">
                        <span className="block whitespace-nowrap">
                          {t(`aggregations.options.mode.${item.mode}`)}
                        </span>
                        {item.mode === 'event' && (
                          <span className="mt-1 block text-xs text-default-500">
                            {t('aggregations.referenceShort', {
                              name: streamName(item.referenceDatastreamId),
                            })}
                          </span>
                        )}
                        {item.mode === 'sampled' &&
                          item.minCoverage != null && (
                            <span className="mt-1 block text-xs text-default-500">
                              {t('aggregations.coverageShort', {
                                value: Math.round(item.minCoverage * 100),
                              })}
                            </span>
                          )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4">
                        {item.ignoreQuality
                          ? t('aggregations.qualityIgnored')
                          : t('aggregations.qualityMin', {
                              value: item.minInputQuality,
                            })}
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex flex-wrap gap-1">
                          <Chip
                            size="sm"
                            variant="flat"
                            color={item.enabled ? 'success' : 'default'}
                          >
                            {t(
                              item.enabled
                                ? 'aggregations.filters.enabled'
                                : 'aggregations.filters.disabled'
                            )}
                          </Chip>
                          <Chip
                            size="sm"
                            variant="flat"
                            color={item.initialized ? 'primary' : 'warning'}
                          >
                            {t(
                              item.initialized
                                ? 'aggregations.initialized'
                                : 'aggregations.filters.pending'
                            )}
                          </Chip>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex gap-1">
                          <Button
                            size="sm"
                            variant="light"
                            onPress={() => setDetailId(item.id)}
                            aria-label={t('aggregations.configurationDetails', {
                              id: item.id,
                            })}
                          >
                            {t('aggregations.details')}
                          </Button>
                          <Button
                            size="sm"
                            variant="flat"
                            color={item.enabled ? 'default' : 'primary'}
                            isDisabled={busy || loading}
                            isLoading={mutation === item.id}
                            onPress={() =>
                              void mutate({
                                kind: 'toggle',
                                configuration: item,
                              })
                            }
                          >
                            {t(
                              item.enabled
                                ? 'aggregations.disable'
                                : 'aggregations.enable'
                            )}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!filtered.length && (
              <div className="px-5 py-12 text-center">
                <p className="font-medium">
                  {t(
                    configurations.length
                      ? 'aggregations.noMatches'
                      : 'aggregations.empty'
                  )}
                </p>
                {!configurations.length && (
                  <p className="mt-2 text-sm text-default-500">
                    {t('aggregations.emptyHint')}
                  </p>
                )}
              </div>
            )}
            <p className="border-t border-default-100 px-4 py-3 text-xs text-default-500">
              {t('aggregations.serviceHint')}
            </p>
          </>
        )}
      </section>
      <AggregationDetails
        configuration={
          configurations?.find((item) => item.id === detailId) ?? null
        }
        streamName={streamName}
        busy={busy || loading}
        onDelete={(configuration) =>
          void mutate({ kind: 'delete', configuration })
        }
        onClose={() => setDetailId(null)}
      />
    </div>
  )
}

export default function AggregationsPage({
  sources,
}: {
  sources: AggregationSource[]
}) {
  const { t } = useTranslation()
  const { token } = useAuth()
  const [sourceId, setSourceId] = useState(
    sources.find((source) => source.isPrimary)?.id ?? sources[0]?.id ?? ''
  )
  const [mounted, setMounted] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  const source = sources.find((item) => item.id === sourceId)
  const sourceToken =
    mounted && source?.authorizationEnabled
      ? source.isPrimary
        ? (token ?? getDataSourceToken(source.endpoint))
        : getDataSourceToken(source.endpoint)
      : null
  const allowed =
    source && canManageAggregations(sourceToken, source.authorizationEnabled)
  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-default-50 px-4 py-6 text-foreground sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">{t('aggregations.title')}</h1>
            <p className="mt-1 max-w-3xl text-sm text-default-500">
              {t('aggregations.subtitle')}
            </p>
          </div>
          <Button as={NextLink} href="/" size="sm" variant="bordered">
            {t('data_sources.back_to_map')}
          </Button>
        </header>
        <div className="flex flex-wrap items-end gap-4 rounded-xl border border-default-200 bg-content1 p-4">
          <label className="flex w-full max-w-sm flex-col gap-1.5 text-sm font-medium">
            {t('aggregations.source')}
            <select
              className={aggregationControl}
              value={sourceId}
              disabled={busy}
              onChange={(event) => setSourceId(event.target.value)}
            >
              {sources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <p className="pb-2 text-xs text-default-500">
            {t('aggregations.liveHint')}
          </p>
        </div>
        {!mounted ? (
          <Spinner label={t('aggregations.loading')} />
        ) : !allowed ? (
          <div
            role="alert"
            className="rounded-xl border border-warning-200 bg-warning-50 p-5 text-sm text-warning-800"
          >
            <p>{t('aggregations.errors.access')}</p>
            <NextLink
              className="mt-2 inline-block underline"
              href={
                source?.isPrimary && siteConfig.authorizationEnabled && !token
                  ? '/login'
                  : '/data-sources'
              }
            >
              {t('aggregations.manageLogins')}
            </NextLink>
          </div>
        ) : (
          <AggregationWorkspace
            key={source.id}
            source={source}
            token={sourceToken}
            onBusyChange={setBusy}
          />
        )}
      </div>
    </main>
  )
}
