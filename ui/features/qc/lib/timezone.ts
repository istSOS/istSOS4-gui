const MINUTE = 60000

export const UTC_OFFSETS = Array.from(
  { length: 53 },
  (_, index) => -720 + index * 30
)
export const validUtcOffset = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= -720 &&
  value <= 840 &&
  value % 15 === 0

/** Browser offsets have the opposite sign to the fixed UTC selector. */
export function browserUtcOffset(date = new Date()): number {
  const offset = -date.getTimezoneOffset()
  return validUtcOffset(offset) ? offset || 0 : 0
}

export function formatUtcOffset(minutes: number): string {
  const absolute = Math.abs(minutes)
  return `${minutes < 0 ? '-' : '+'}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
}

/** Accept the editor's zone-less UTC values and API timestamps with Z/offset. */
export function utcTimestamp(value: string): number {
  if (!value) return NaN
  return Date.parse(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`
  )
}

// Editor state remains UTC. Only datetime-local controls use the selected offset.
export function toOffsetInput(utc: string, minutes: number): string {
  if (!utc) return ''
  const timestamp = utcTimestamp(utc)
  return Number.isFinite(timestamp)
    ? new Date(timestamp + minutes * MINUTE).toISOString().slice(0, -1)
    : ''
}

export function fromOffsetInput(local: string, minutes: number): string {
  if (!local) return ''
  const timestamp = Date.parse(`${local}Z`)
  return Number.isFinite(timestamp)
    ? new Date(timestamp - minutes * MINUTE).toISOString().slice(0, -1)
    : ''
}

export function formatObservationTime(
  value: string,
  minutes: number,
  compact = false
): string {
  return value
    .split('/')
    .map((instant) => {
      const timestamp = compact ? utcTimestamp(instant) : Date.parse(instant)
      if (!Number.isFinite(timestamp)) return instant
      if (!compact && minutes === 0 && instant.endsWith('Z')) return instant
      const iso = new Date(timestamp + minutes * MINUTE).toISOString()
      // Minute offsets do not change fractional seconds; retain source precision.
      const fraction = instant.match(/\.(\d+)/)?.[1]
      return (
        (compact ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 19)) +
        (fraction ? `.${fraction}` : '') +
        (compact ? '' : formatUtcOffset(minutes))
      )
    })
    .join(compact ? ' / ' : '/')
}

export function chartTimeLabel(
  timestamp: number,
  minutes: number,
  wide: boolean
): string {
  const iso = new Date(timestamp + minutes * MINUTE).toISOString()
  return wide ? iso.slice(0, 16).replace('T', ' ') : iso.slice(11, 16)
}
