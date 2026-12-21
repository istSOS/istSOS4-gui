import {
  AggregationError,
  aggregationBody,
  aggregationCollection,
  aggregationContext,
  aggregationDatastreams,
  aggregationFailure,
  aggregationUpstream,
} from '@/server/aggregations'

const configurationId = (body: Record<string, unknown>) => {
  if (!Number.isSafeInteger(body.id) || Number(body.id) < 1)
    throw new AggregationError('request', 400)
  return Number(body.id)
}

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams
    const context = await aggregationContext(request, params.get('sourceId'))
    const configurations = await aggregationCollection(
      context,
      'Aggregations',
      ''
    )
    return Response.json({
      configurations,
      datastreams: await aggregationDatastreams(context),
    })
  } catch (error) {
    return aggregationFailure(error)
  }
}

export async function POST(request: Request) {
  try {
    const body = await aggregationBody(request)
    const context = await aggregationContext(request, body.sourceId)
    if (
      !body.configuration ||
      typeof body.configuration !== 'object' ||
      Array.isArray(body.configuration)
    )
      throw new AggregationError('request', 400)
    const configuration = await aggregationUpstream(
      context,
      'Aggregations',
      'POST',
      body.configuration
    )
    return Response.json({ configuration }, { status: 201 })
  } catch (error) {
    return aggregationFailure(error)
  }
}

export async function PATCH(request: Request) {
  try {
    const body = await aggregationBody(request)
    const id = configurationId(body)
    if (typeof body.enabled !== 'boolean')
      throw new AggregationError('request', 400)
    const context = await aggregationContext(request, body.sourceId)
    const configuration = await aggregationUpstream(
      context,
      `Aggregations(${id})`,
      'PATCH',
      { enabled: body.enabled }
    )
    return Response.json({ configuration })
  } catch (error) {
    return aggregationFailure(error)
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await aggregationBody(request)
    const id = configurationId(body)
    const context = await aggregationContext(request, body.sourceId)
    await aggregationUpstream(
      context,
      `Aggregations(${id})`,
      'DELETE',
      undefined,
      {
        allowEmpty: true,
      }
    )
    return Response.json({ deleted: true })
  } catch (error) {
    return aggregationFailure(error)
  }
}
