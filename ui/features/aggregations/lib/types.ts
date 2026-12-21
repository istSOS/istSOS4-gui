export type AggregationSource = {
  id: string
  name: string
  endpoint: string
  authorizationEnabled: boolean
  isPrimary: boolean
}

export type AggregationDatastream = {
  id: string
  name: string
  thing: string
  unit: string
}

export const aggregationModes = ['sampled', 'event'] as const
export const boundaryModes = ['right_closed', 'left_closed'] as const
export const labelModes = ['right', 'left'] as const

// Settings of one Datastream, as stored by the istSOS4 /Aggregations API.
export type AggregationSettings = {
  datastreamId: number
  enabled: boolean
  mode: (typeof aggregationModes)[number]
  referenceDatastreamId: number | null
  ignoreQuality: boolean
  minInputQuality: number
  forceQuality: number | null
  minCoverage: number | null
  maxConsecutiveMissing: number | null
  boundaryMode: (typeof boundaryModes)[number]
  label: (typeof labelModes)[number]
  utcOffsetMinutes: number
  startTime: string | null
  endTime: string | null
  missingValues: number[]
}

export type AggregationCreate = Partial<AggregationSettings> &
  Pick<AggregationSettings, 'datastreamId' | 'minInputQuality'>

export type AggregationConfiguration = AggregationSettings & {
  id: number
  initialized: boolean
}
