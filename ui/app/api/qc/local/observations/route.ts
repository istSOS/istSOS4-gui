import { cookies } from 'next/headers'

import {
  getPrimaryDataSource,
  readDataSourcesConfigFile,
} from '@/server/data-sources/config'
import { qcDatastream } from '@/server/qcData'

import { phenomenonTimeWindowFilter } from '@/lib/phenomenonTime'

// A single bounded page. Observation JSON is forwarded as text so JS never
// rounds large integer IDs/results before Python parses it.
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return Response.json(
        { error: 'A JSON object is required' },
        { status: 400 }
      )
    const sources = await readDataSourcesConfigFile()
    const source = sources.find((item) => item.id === body.sourceId)
    if (!source)
      return Response.json({ error: 'Unknown source' }, { status: 400 })
    const id = body.datastreamId
    if (
      typeof id !== 'string' ||
      !/^(\d+|'(?:[^']|'')+')$/.test(id) ||
      id.length > 512
    )
      return Response.json(
        { error: 'Invalid SensorThings Datastream key' },
        { status: 400 }
      )
    const token =
      typeof body.token === 'string' && body.token.length <= 16000
        ? body.token
        : source.id === getPrimaryDataSource(sources)?.id
          ? (await cookies()).get('token')?.value
          : null
    const fetchSource = (url: URL) =>
      fetch(url, {
        headers:
          source.authorizationEnabled && token
            ? { Authorization: `Bearer ${token}` }
            : {},
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30000)]),
      })
    const base = new URL(source.apiRoot.replace(/\/+$/, '') + '/')
    if (body.action === 'datastream') {
      const url = new URL(
        `${base.pathname}Datastreams(${encodeURIComponent(id)})`,
        base
      )
      url.searchParams.set('$expand', 'Thing,ObservedProperty')
      const response = await fetchSource(url)
      if (!response.ok)
        return Response.json(
          { error: `Source returned HTTP ${response.status}` },
          {
            status: [401, 403].includes(response.status)
              ? response.status
              : 502,
          }
        )
      const raw = await response.json()
      const unit = raw.unitOfMeasurement ?? {}
      const property = raw.ObservedProperty ?? {}
      const propertyId = property['@iot.id'] ?? property.id
      // An unsafe numeric metadata ID must not falsely establish property equality.
      const exactPropertyId =
        typeof propertyId === 'number' && !Number.isSafeInteger(propertyId)
          ? ''
          : String(propertyId ?? '')
      return Response.json(
        {
          datastream: qcDatastream(raw),
          descriptor: {
            id: id.startsWith("'") ? id.slice(1, -1).replace(/''/g, "'") : id,
            sourceId: source.id,
            name: String(raw.name ?? ''),
            observationType: raw.observationType ?? null,
            unit: {
              name: String(unit.name ?? ''),
              symbol: String(unit.symbol ?? ''),
              definition: String(unit.definition ?? ''),
            },
            observedProperty: {
              id: exactPropertyId,
              name: String(property.name ?? ''),
              definition: String(property.definition ?? ''),
            },
          },
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }
    const start = new Date(body.start),
      end = new Date(body.end)
    if (
      typeof body.start !== 'string' ||
      typeof body.end !== 'string' ||
      !body.start ||
      !body.end ||
      !Number.isFinite(+start) ||
      !Number.isFinite(+end) ||
      start > end
    )
      return Response.json(
        { error: 'Invalid temporal interval' },
        { status: 400 }
      )
    const path = `${base.pathname}Datastreams(${encodeURIComponent(id)})/Observations`
    const url = new URL(path, base)
    if (body.next) {
      if (typeof body.next !== 'string' || body.next.length > 8192)
        throw new Error('Invalid pagination link')
      const next = new URL(body.next, url)
      // Never forward credentials outside the selected collection, including redirects.
      if (
        decodeURIComponent(next.pathname) !== decodeURIComponent(path) ||
        next.username ||
        next.password
      )
        throw new Error('Invalid pagination path')
      url.search = next.search
    }
    const history = body.scope === 'history'
    if (
      history &&
      (!Number.isInteger(body.remaining) ||
        body.remaining < 1 ||
        body.remaining > 20000)
    )
      return Response.json({ error: 'Invalid history size' }, { status: 400 })
    url.searchParams.set(
      '$top',
      String(history ? Math.min(5000, body.remaining) : 5000)
    )
    url.searchParams.set(
      '$select',
      '@iot.id,phenomenonTime,result,resultQuality'
    )
    if (body.versions === true || body.versions === 'auto') {
      url.searchParams.set(
        '$select',
        '@iot.id,phenomenonTime,result,resultQuality,systemTimeValidity'
      )
      url.searchParams.set('$expand', 'Commit($select=id)')
    }
    url.searchParams.set(
      '$orderby',
      `phenomenonTime ${history ? 'desc' : 'asc'}`
    )
    url.searchParams.set(
      '$filter',
      history
        ? `phenomenonTime lt ${start.toISOString()}`
        : phenomenonTimeWindowFilter(start.toISOString(), end.toISOString())
    )
    let upstream = await fetchSource(url)
    let versionMetadata =
      body.versions === true || body.versions === 'auto'
        ? 'available'
        : 'not-requested'
    if (body.versions === 'auto' && [400, 422].includes(upstream.status)) {
      await upstream.body?.cancel()
      url.searchParams.set(
        '$select',
        '@iot.id,phenomenonTime,result,resultQuality'
      )
      url.searchParams.delete('$expand')
      upstream = await fetchSource(url)
      versionMetadata = 'unavailable'
    }
    if (!upstream.ok)
      return Response.json(
        { error: `Source returned HTTP ${upstream.status}` },
        {
          status: [401, 403].includes(upstream.status) ? upstream.status : 502,
        }
      )
    // Bound even an upstream that ignores $top, before buffering its body.
    const reader = upstream.body?.getReader()
    if (!reader) throw new Error('Empty upstream response')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 8 * 1024 * 1024) throw new Error('Source page exceeds 8 MiB')
        chunks.push(value)
      }
    } finally {
      await reader.cancel()
    }
    return new Response(new Blob(chunks as BlobPart[]), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Local-QC-Version-Metadata': versionMetadata,
      },
    })
  } catch (error) {
    return Response.json(
      {
        error: error instanceof Error ? error.message : 'Page retrieval failed',
      },
      { status: 502 }
    )
  }
}
