import { isProcessingState } from '@/features/aggregations/lib/processingState'

import {
  AggregationError,
  aggregationContext,
  aggregationFailure,
  aggregationUpstream,
} from '@/server/aggregations'

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams
    const rawId = params.get('id')
    const id = Number(rawId)
    if (!rawId || !/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(id))
      throw new AggregationError('request', 400)
    const context = await aggregationContext(request, params.get('sourceId'))
    const processingState = await aggregationUpstream(
      context,
      `AggregationConfigurations(${id})/ProcessingState`
    )
    if (!isProcessingState(processingState, id))
      throw new AggregationError('response', 502)
    return Response.json({ processingState })
  } catch (error) {
    return aggregationFailure(error)
  }
}
