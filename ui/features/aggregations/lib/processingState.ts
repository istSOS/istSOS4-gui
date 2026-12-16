import { bucketIntervals, processingStatuses } from './types'
import type { AggregationProcessingState } from './types'

const recordValue = (raw: unknown): Record<string, unknown> | null =>
  raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const checkpointTimestamp = (raw: unknown): string | null =>
  typeof raw === 'string' &&
  /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(raw) &&
  Number.isFinite(Date.parse(raw))
    ? raw
    : null

// Checkpoints are extensible. Read known fields without dropping unknown data
// or treating bootstrap cursors as completeness percentages.
export function processingProgress(raw: unknown) {
  const checkpoint = recordValue(raw)
  const frontiers = recordValue(checkpoint?.frontiers)
  return {
    domainStart: checkpointTimestamp(checkpoint?.domainStart),
    changesThrough: checkpointTimestamp(checkpoint?.changesThrough),
    frontiers: frontiers
      ? bucketIntervals.map((interval) => ({
          interval,
          cursor: checkpointTimestamp(frontiers[interval]),
        }))
      : [],
  }
}

export function processingErrorContext(raw: unknown) {
  const error = recordValue(raw)
  return {
    interval: bucketIntervals.includes(
      error?.interval as (typeof bucketIntervals)[number]
    )
      ? (error.interval as (typeof bucketIntervals)[number])
      : null,
    windowStart: checkpointTimestamp(error?.windowStart),
    windowEnd: checkpointTimestamp(error?.windowEnd),
  }
}

export function isProcessingState(
  raw: unknown,
  configurationId: number
): raw is AggregationProcessingState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const state = raw as Record<string, unknown>
  const timestamp = (value: unknown) =>
    typeof value === 'string' && Number.isFinite(Date.parse(value))
  const record = (value: unknown) =>
    !!value && typeof value === 'object' && !Array.isArray(value)
  return (
    state.configurationId === configurationId &&
    processingStatuses.includes(
      state.status as AggregationProcessingState['status']
    ) &&
    typeof state.phase === 'string' &&
    ['discovery', 'aggregation'].includes(state.phase) &&
    (state.runId === null || typeof state.runId === 'string') &&
    ['lastStartedAt', 'lastFinishedAt', 'lastSuccessfulAt'].every(
      (key) => state[key] === null || timestamp(state[key])
    ) &&
    timestamp(state.updatedAt) &&
    Number.isSafeInteger(state.consecutiveFailures) &&
    Number(state.consecutiveFailures) >= 0 &&
    (state.lastError === null ||
      (record(state.lastError) &&
        typeof (state.lastError as Record<string, unknown>).step === 'string' &&
        typeof (state.lastError as Record<string, unknown>).message ===
          'string')) &&
    (state.checkpoint === null || record(state.checkpoint))
  )
}

// Limit concurrent reads and stop assigning work as soon as the view changes.
export async function readProcessingStates(
  ids: number[],
  read: (id: number) => Promise<AggregationProcessingState>,
  signal: AbortSignal,
  onResult: (
    id: number,
    state: AggregationProcessingState | null,
    error?: unknown
  ) => void
) {
  const pending = [...new Set(ids)]
  let index = 0
  await Promise.all(
    Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (!signal.aborted && index < pending.length) {
        const id = pending[index++]
        try {
          const state = await read(id)
          if (!signal.aborted) onResult(id, state)
        } catch (error) {
          if (!signal.aborted) onResult(id, null, error)
        }
      }
    })
  )
}
