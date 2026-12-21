// Resolution of the observation chart: raw observations or the aggregates the
// istSOS4 aggregation service writes (GET /Datastreams(id)/Aggregates).

export const aggregateIntervals = [
  'PT10M',
  'PT1H',
  'P1D',
  'P7D',
  'P1M',
  'P1Y',
] as const
export const aggregateFunctions = ['avg', 'min', 'max', 'sum', 'count'] as const

export type AggregateInterval = (typeof aggregateIntervals)[number]
export type AggregateFunction = (typeof aggregateFunctions)[number]
export type ChartResolution = {
  interval: 'raw' | 'auto' | AggregateInterval
  /** Statistics drawn together, one series each; never empty. */
  funcs: AggregateFunction[]
  /** Datastream keys whose raw observations are drawn next to the aggregates. */
  rawKeys?: string[]
}

export const defaultChartResolution: ChartResolution = {
  interval: 'raw',
  funcs: ['avg'],
}

const DAY_MS = 86_400_000
// Up to which window length each interval is picked: the chart keeps a few
// hundred to ~1500 points whatever the window.
const AUTO_LIMITS: Array<[number, AggregateInterval | null]> = [
  [2 * DAY_MS, null],
  [10 * DAY_MS, 'PT10M'],
  [60 * DAY_MS, 'PT1H'],
  [3 * 365 * DAY_MS, 'P1D'],
  [20 * 365 * DAY_MS, 'P1M'],
]

/** Interval for a window in auto mode; null means raw observations. */
export function autoAggregateInterval(
  start?: string | null,
  end?: string | null
): AggregateInterval | null {
  const span = Date.parse(end ?? '') - Date.parse(start ?? '')
  if (!Number.isFinite(span)) return null
  for (const [limit, interval] of AUTO_LIMITS)
    if (span <= limit) return interval
  return 'P1Y'
}

/** The next longer interval, used when the service skips a short one. */
export function longerAggregateInterval(interval: AggregateInterval) {
  return aggregateIntervals[aggregateIntervals.indexOf(interval) + 1] ?? null
}
