export type ReferenceInfo = {
  slot: string
  name: string
  id: string
  sourceId: string
  unit: string
  count: number
  invalidTimestamps: number
  duplicateObservations: number
}
export type ReferenceSeries = ReferenceInfo & {
  points: [number, number | null, number?, string?, string?][]
  visible?: boolean
}
export const REFERENCE_COLORS: Record<string, string> = {
  ref1: '#8e44ad',
  ref2: '#b9770e',
}
