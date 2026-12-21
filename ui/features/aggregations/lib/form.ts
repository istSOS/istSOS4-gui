import type {
  AggregationCreate,
  AggregationDatastream,
  AggregationSettings,
} from './types'

// Defaults match the istSOS4 /Aggregations API, so an untouched field sends
// the same value the backend would use.
export const initialAggregationForm = {
  datastreamId: '',
  mode: 'sampled' as AggregationSettings['mode'],
  referenceDatastreamId: '',
  minInputQuality: '2',
  ignoreQuality: false,
  forceQuality: '',
  minCoverage: '',
  maxConsecutiveMissing: '',
  boundaryMode: 'right_closed' as AggregationSettings['boundaryMode'],
  label: 'right' as AggregationSettings['label'],
  utcOffsetMinutes: '60',
  startTime: '',
  endTime: '',
  missingValues: '-999.9',
  enabled: true,
}

export type AggregationFormValues = typeof initialAggregationForm
export class AggregationFormError extends Error {
  constructor(
    public code: string,
    public field: keyof AggregationFormValues
  ) {
    super(code)
  }
}

export function buildAggregationPayload(
  form: AggregationFormValues,
  streams: AggregationDatastream[]
): AggregationCreate {
  const stream = (field: 'datastreamId' | 'referenceDatastreamId') => {
    if (!streams.some((item) => item.id === form[field]))
      throw new AggregationFormError('required', field)
    return Number(form[field])
  }
  const integer = (
    field: keyof AggregationFormValues,
    minimum: number,
    maximum: number
  ) => {
    const raw = String(form[field]).trim()
    if (!raw) return null
    const value = Number(raw)
    if (!/^-?\d+$/.test(raw) || value < minimum || value > maximum)
      throw new AggregationFormError('integer', field)
    return value
  }
  const datetime = (field: 'startTime' | 'endTime') => {
    const raw = form[field].trim()
    if (!raw) return null
    if (
      !/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(raw) ||
      !Number.isFinite(Date.parse(raw))
    )
      throw new AggregationFormError('datetime', field)
    return raw
  }

  const datastreamId = stream('datastreamId')
  const event = form.mode === 'event'
  const referenceDatastreamId = event ? stream('referenceDatastreamId') : null
  if (referenceDatastreamId === datastreamId)
    throw new AggregationFormError('differentStreams', 'referenceDatastreamId')
  const required = (
    field: 'minInputQuality' | 'utcOffsetMinutes',
    minimum: number,
    maximum: number
  ) => {
    const value = integer(field, minimum, maximum)
    if (value === null) throw new AggregationFormError('integer', field)
    return value
  }
  const minInputQuality = required('minInputQuality', 0, 3)
  const utcOffsetMinutes = required('utcOffsetMinutes', -840, 840)
  let minCoverage: number | null = null
  if (!event && form.minCoverage.trim()) {
    minCoverage = Number(form.minCoverage)
    if (!Number.isFinite(minCoverage) || minCoverage <= 0 || minCoverage > 1)
      throw new AggregationFormError('coverage', 'minCoverage')
  }
  const startTime = datetime('startTime')
  const endTime = datetime('endTime')
  if (startTime && endTime && Date.parse(startTime) >= Date.parse(endTime))
    throw new AggregationFormError('period', 'endTime')
  const missingValues = form.missingValues.trim()
    ? form.missingValues.split(',').map((part) => part.trim())
    : []
  if (missingValues.some((part) => !part || !Number.isFinite(Number(part))))
    throw new AggregationFormError('numberList', 'missingValues')

  return {
    datastreamId,
    enabled: form.enabled,
    mode: form.mode,
    referenceDatastreamId,
    ignoreQuality: form.ignoreQuality,
    minInputQuality,
    forceQuality: integer('forceQuality', 0, Number.MAX_SAFE_INTEGER),
    minCoverage,
    maxConsecutiveMissing: event
      ? null
      : integer('maxConsecutiveMissing', 0, 2147483647),
    boundaryMode: form.boundaryMode,
    label: form.label,
    utcOffsetMinutes,
    startTime,
    endTime,
    missingValues: [...new Set(missingValues.map(Number))],
  }
}
