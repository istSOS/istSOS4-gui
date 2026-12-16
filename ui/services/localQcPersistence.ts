'use server'

import { withAuthHeaders } from '@/services/fetch'

import { cookies } from 'next/headers'

import {
  getPrimaryDataSource,
  readDataSourcesConfigFile,
} from '@/server/data-sources/config'

export type PersistenceHttp = {
  status: number | null
  text: string
  error?: string
}
export type PersistenceRequest = {
  sourceId: string
  datastreamId: string
  token?: string | null
  action: 'metadata' | 'read' | 'patch'
  filter?: string
  next?: string | null
  body?: string
  message?: string
}
const MAX_BYTES = 256 * 1024

async function boundedText(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let size = 0,
    text = ''
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 8 * 1024 * 1024)
        throw Error('Persistence response exceeds 8 MiB')
      text += decoder.decode(part.value, { stream: true })
    }
    return text + decoder.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Fixed configured-source HTTP forwarding only; no scientific processing or new API route. */
export async function localQcPersistence(
  request: PersistenceRequest
): Promise<PersistenceHttp> {
  let sent = false
  try {
    const sources = await readDataSourcesConfigFile(),
      source = sources.find((s) => s.id === request.sourceId)
    if (
      !source ||
      !/^-?(?:0|[1-9]\d*)$/.test(request.datastreamId) ||
      request.datastreamId.length > 20
    )
      return { status: 400, text: 'Invalid configured source or Datastream ID' }
    let token = request.token
    if (!token && source.id === getPrimaryDataSource(sources)?.id)
      token = (await cookies()).get('token')?.value
    if (source.authorizationEnabled) {
      if (!token || token.length > 16000)
        return {
          status: 401,
          text: 'Sign in to this data source before persistence',
        }
      let claims: { role?: string; exp?: number }
      try {
        claims = JSON.parse(
          Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
        )
      } catch {
        return { status: 401, text: 'Invalid data-source token' }
      }
      if (
        typeof claims.exp !== 'number' ||
        !Number.isFinite(claims.exp) ||
        claims.exp <= Date.now() / 1000
      )
        return { status: 401, text: 'Data-source authentication expired' }
      if (!claims.role || ['viewer', 'guest', 'qc'].includes(claims.role))
        return {
          status: 403,
          text: 'This role cannot perform interactive versioned observation writes',
        }
      // Claims provide an early gate; the istSOS4 backend verifies signatures and enforces row permissions.
    }
    const base = new URL(source.apiRoot.replace(/\/+$/, '') + '/')
    let url = new URL(`Datastreams(${request.datastreamId})`, base),
      method = 'GET'
    let headers: Record<string, string> = source.authorizationEnabled
      ? withAuthHeaders(token, {}, source.apiRoot)
      : {}
    if (request.action === 'metadata')
      url.searchParams.set('$select', 'id,name,observationType')
    else if (request.action === 'read') {
      if (
        typeof request.filter !== 'string' ||
        !/^id eq -?\d+(?: or id eq -?\d+){0,99}$/.test(request.filter)
      )
        return { status: 400, text: 'Invalid bounded preflight filter' }
      url = new URL(`Datastreams(${request.datastreamId})/Observations`, base)
      if (request.next) {
        if (typeof request.next !== 'string' || request.next.length > 8192)
          return { status: 400, text: 'Invalid preflight continuation' }
        const next = new URL(request.next, url)
        if (
          decodeURIComponent(next.pathname) !==
            decodeURIComponent(url.pathname) ||
          next.username ||
          next.password
        )
          return { status: 400, text: 'Invalid preflight collection' }
        url.search = next.search
      }
      url.searchParams.set('$top', '100')
      url.searchParams.set('$filter', request.filter)
      url.searchParams.set(
        '$select',
        'id,phenomenonTime,result,resultQuality,systemTimeValidity'
      )
      url.searchParams.set('$expand', 'Commit($select=id,message,author,date)')
    } else if (request.action === 'patch') {
      if (
        typeof request.body !== 'string' ||
        Buffer.byteLength(request.body, 'utf8') > MAX_BYTES
      )
        return { status: 413, text: 'Bulk request exceeds 256 KiB' }
      if (
        typeof request.message !== 'string' ||
        !request.message.trim() ||
        !/^[\x20-\x7e]+$/.test(request.message) ||
        request.message.length > 255
      )
        return { status: 400, text: 'Invalid commit-message header' }
      let sets: unknown
      try {
        sets = JSON.parse(request.body)
      } catch {
        return { status: 400, text: 'Invalid bulk JSON' }
      }
      if (
        !Array.isArray(sets) ||
        !sets.length ||
        sets.some(
          (s) =>
            !s ||
            Object.keys(s).sort().join(',') !==
              'Datastream,components,dataArray' ||
            !s.Datastream ||
            Object.keys(s.Datastream).join(',') !== '@iot.id' ||
            !Array.isArray(s.components) ||
            !s.components.includes('@iot.id') ||
            s.components.length < 2 ||
            new Set(s.components).size !== s.components.length ||
            s.components.some(
              (k: string) => !['@iot.id', 'result', 'resultQuality'].includes(k)
            ) ||
            !Array.isArray(s.dataArray) ||
            s.dataArray.some(
              (r: unknown) =>
                !Array.isArray(r) || r.length !== s.components.length
            )
        )
      )
        return { status: 400, text: 'Invalid bounded observation payload' }
      const identities = [
        ...request.body.matchAll(
          /"Datastream"\s*:\s*\{\s*"@iot.id"\s*:\s*(-?\d+)\s*\}/g
        ),
      ]
      if (
        identities.length !== sets.length ||
        identities.some(
          (match) => BigInt(match[1]) !== BigInt(request.datastreamId)
        ) ||
        sets.reduce((n, s) => n + s.dataArray.length, 0) > 100
      )
        return {
          status: 400,
          text: 'Bulk Datastream mismatch or row limit exceeded',
        }
      url = new URL('BulkObservations', base)
      method = 'PATCH'
      headers = {
        ...headers,
        'Content-Type': 'application/json',
        'commit-message': request.message,
      }
    } else return { status: 400, text: 'Unsupported persistence request' }
    sent = true
    const response = await fetch(url, {
      method,
      headers,
      ...(method === 'PATCH' ? { body: request.body } : {}),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    return { status: response.status, text: await boundedText(response) }
  } catch (error) {
    // A lost PATCH response is ambiguous. No retry is attempted here.
    return { status: sent ? null : 400, text: '', error: String(error) }
  }
}
