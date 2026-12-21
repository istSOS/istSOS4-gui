import { normalizedBasePath } from '@/config/paths'

export class AggregationRequestError extends Error {
  constructor(
    public code: string,
    public detail?: string
  ) {
    super(code)
  }
}

export async function aggregationRequest(
  sourceId: string,
  token: string | null,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: unknown
    signal?: AbortSignal
  } = {}
) {
  const method = options.method ?? 'GET'
  let response: Response
  try {
    response = await fetch(
      `${normalizedBasePath}/api/aggregations${method === 'GET' ? `?${new URLSearchParams({ sourceId })}` : ''}`,
      {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(method !== 'GET'
          ? { body: JSON.stringify({ ...(options.body as object), sourceId }) }
          : {}),
        cache: 'no-store',
        signal: options.signal,
      }
    )
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new AggregationRequestError(
      method === 'GET' ? 'unavailable' : 'mutationUnknown'
    )
  }
  const data = await response.json().catch(() => null)
  if (!response.ok)
    throw new AggregationRequestError(data?.errorCode ?? 'request', data?.error)
  if (
    method === 'GET'
      ? !Array.isArray(data?.configurations) ||
        !Array.isArray(data?.datastreams)
      : method === 'DELETE'
        ? data?.deleted !== true
        : !Number.isSafeInteger(data?.configuration?.id)
  )
    throw new AggregationRequestError(
      method === 'GET' ? 'response' : 'mutationUnknown'
    )
  return data
}
