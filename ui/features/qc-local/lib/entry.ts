import { utcTimestamp, validUtcOffset } from '@/features/qc/lib/timezone'

export type LocalQcSelection = {
  sourceId: string
  datastreamId: string
  start: string
  end: string
  utcOffset: number | null
}

/** Selection only: URLs never carry credentials, drafts or observation data. */
export function localQcHref(selection: LocalQcSelection) {
  const params = new URLSearchParams()
  for (const key of ['sourceId', 'datastreamId', 'start', 'end'] as const) {
    if (selection[key]) params.set(key, selection[key])
  }
  if (selection.utcOffset !== null)
    params.set('utcOffset', String(selection.utcOffset))
  return params.size ? `/qc?${params}` : '/qc'
}

export function localQcSelection(
  params: Record<string, string | string[] | undefined>
): LocalQcSelection {
  const text = (key: string) =>
    typeof params[key] === 'string' ? (params[key] as string) : ''
  const start = text('start'),
    end = text('end')
  const validRange =
    Number.isFinite(utcTimestamp(start)) &&
    Number.isFinite(utcTimestamp(end)) &&
    utcTimestamp(start) <= utcTimestamp(end)
  const offsetText = text('utcOffset').trim()
  const offset = offsetText ? Number(offsetText) : null
  return {
    sourceId: text('sourceId'),
    datastreamId: text('datastreamId'),
    start: validRange ? start : '',
    end: validRange ? end : '',
    utcOffset: validUtcOffset(offset) ? offset : null,
  }
}
