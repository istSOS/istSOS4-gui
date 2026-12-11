import type { HistoryWindow } from '@/features/from-to/lib/historyWindow'
import { getDataSourceToken } from '@/lib/dataSourceTokens'
import type { Datastream, Thing } from '@/types/domain'

export function datastreamHistorySource(stream: Datastream, thing: Thing | null) {
  const endpoint = stream.__sourceEndpoint ?? thing?.__sourceEndpoint
  const id = stream.__sourceId ?? thing?.__sourceId
  // The initial primary-only rows can use the API root as a temporary ID.
  // Keep those links in the original form without exposing the endpoint.
  return { endpoint, sourceId: id === endpoint ? undefined : id }
}

export function historyUrl(path: string, window: HistoryWindow, sourceId?: string) {
  const query = new URLSearchParams({ from: window.from, to: window.to })
  if (sourceId) query.set('sourceId', sourceId)
  return `/history/${path}?${query.toString()}`
}

export function historyRequestSource(endpoint?: string) {
  return endpoint ? { endpoint, token: getDataSourceToken(endpoint) ?? undefined } : {}
}
