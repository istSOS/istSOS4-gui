'use client'

import { useEffect, useState } from 'react'

import { AggregationRequestError, aggregationRequest } from '../lib/client'
import { readProcessingStates } from '../lib/processingState'
import type { AggregationProcessingState } from '../lib/types'

export type ProcessingStateEntry = {
  state: AggregationProcessingState | null
  error: string | null
  fetchedAt: string | null
}

export function useProcessingStates(
  sourceId: string,
  token: string | null,
  ids: number[],
  autoRefresh: boolean
) {
  const [entries, setEntries] = useState<Record<number, ProcessingStateEntry>>(
    {}
  )
  const [refreshing, setRefreshing] = useState(false)
  const [revision, setRevision] = useState(0)
  const idsKey = [...new Set(ids)].sort((a, b) => a - b).join(',')
  useEffect(() => {
    setEntries({})
  }, [sourceId, token])
  useEffect(() => {
    const currentIds = idsKey ? idsKey.split(',').map(Number) : []
    let disposed = false
    let active: AbortController | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = async () => {
      if (disposed || document.hidden || !currentIds.length) return
      const controller = new AbortController()
      active = controller
      setRefreshing(true)
      await readProcessingStates(
        currentIds,
        async (id) => {
          const data = await aggregationRequest(sourceId, token, {
            resource: 'processing-state',
            configurationId: id,
            signal: controller.signal,
          })
          return data.processingState
        },
        controller.signal,
        (id, state, error) => {
          setEntries((previous) => ({
            ...previous,
            [id]: state
              ? { state, error: null, fetchedAt: new Date().toISOString() }
              : {
                  state: previous[id]?.state ?? null,
                  fetchedAt: previous[id]?.fetchedAt ?? null,
                  error:
                    error instanceof AggregationRequestError
                      ? error.code
                      : 'unavailable',
                },
          }))
        }
      )
      if (disposed || active !== controller) return
      active = null
      setRefreshing(false)
      if (autoRefresh && !document.hidden) timer = setTimeout(run, 15000)
    }
    const visibility = () => {
      clearTimeout(timer)
      active?.abort()
      active = null
      setRefreshing(false)
      if (!document.hidden && autoRefresh) void run()
    }
    document.addEventListener('visibilitychange', visibility)
    setRefreshing(false)
    void run()
    return () => {
      disposed = true
      clearTimeout(timer)
      active?.abort()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [sourceId, token, idsKey, autoRefresh, revision])
  return {
    entries,
    refreshing,
    refresh: () => setRevision((value) => value + 1),
  }
}
