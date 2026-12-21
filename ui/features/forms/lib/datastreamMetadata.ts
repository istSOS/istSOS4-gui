import { CHECK_PARAMETERS, checkIssue } from '@/features/qc/lib/checks'
import type { Constraint } from '@/features/qc/lib/types'

import type { KeyValueItem } from '../components/wizard/types'

/** Quality-code slots the QC reads: one per check. */
export const MAX_CHECKS = 4
// Edited by the guided editor; every other key stays in the free list.
export const managedProperties = [
  'samplingFrequency',
  'acquisitionFrequency',
  'constraints',
]
/**
 * New checks in the Datastream form, with the streaming QC's own defaults
 * (ZScore: standard/3, Constants: thresh 0, min_periods 2, Range: no limits).
 */
export const constraintDefaults: Record<string, Constraint> = {
  flagRange: { type: 'flagRange' },
  flagConstants: { type: 'flagConstants', thresh: 0, min_periods: 2 },
  flagZScore: {
    type: 'flagZScore',
    method: 'standard',
    thresh: 3,
    center: true,
  },
}
/**
 * `checkIssue` for the form: the streaming QC accepts either center, while
 * Edit/QC can only rerun a Z-score stored with center=false.
 */
export const formCheckIssue = (constraint: Constraint) =>
  checkIssue(
    constraint.type === 'flagZScore' &&
      (constraint.center === undefined ||
        typeof constraint.center === 'boolean')
      ? { ...constraint, center: false }
      : constraint
  )
export const saqcParameters = CHECK_PARAMETERS
export type MetadataIssue = {
  code: string
  key?: string
  slot?: number
  parameter?: string
}
export class MetadataError extends Error {
  constructor(public issue: MetadataIssue) {
    super(issue.code)
  }
}
const fail = (
  code: string,
  detail: Omit<MetadataIssue, 'code'> = {}
): never => {
  throw new MetadataError({ code, ...detail })
}
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'undefined'
}
const finiteJson = (value: unknown): boolean =>
  typeof value === 'number'
    ? Number.isFinite(value)
    : Array.isArray(value)
      ? value.every(finiteJson)
      : value && typeof value === 'object'
        ? Object.values(value).every(finiteJson)
        : true

export function datastreamPropertyItems(raw: unknown): KeyValueItem[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  return Object.entries(raw).map(([key, value]) => ({
    key,
    value:
      typeof value === 'string' && key !== 'constraints'
        ? value
        : JSON.stringify(value),
    valueType:
      typeof value === 'string' && key !== 'constraints' ? 'text' : 'json',
  }))
}
export function propertyValue(item?: KeyValueItem): unknown {
  if (!item) return undefined
  if (item.valueType === 'json' || item.key.trim() === 'constraints') {
    try {
      const value = JSON.parse(item.value)
      if (!finiteJson(value)) fail('json', { key: item.key })
      return value
    } catch {
      return fail('json', { key: item.key })
    }
  }
  return item.value
}
export function constraintsSignature(items: KeyValueItem[]) {
  const item = items.find((entry) => entry.key.trim() === 'constraints')
  try {
    return stable(propertyValue(item))
  } catch {
    return `invalid:${item?.value}`
  }
}
export function fixedDuration(value: string) {
  if (/^P\d+(?:\.\d+)?W$/.test(value))
    return (
      Number.isFinite(Number(value.slice(1, -1))) &&
      Number(value.slice(1, -1)) > 0
    )
  const match =
    /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value
    )
  if (!match || value.endsWith('T')) return false
  const seconds =
    Number(match[1] ?? 0) * 86400 +
    Number(match[2] ?? 0) * 3600 +
    Number(match[3] ?? 0) * 60 +
    Number(match[4] ?? 0)
  return Number.isFinite(seconds) && seconds > 0
}
export function constraintProblem(raw: unknown): MetadataIssue | null {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    typeof (raw as Constraint).type !== 'string'
  )
    return { code: 'constraint' }
  const constraint = raw as Constraint
  if (Object.hasOwn(constraint, 'column') && constraint.column !== 'result')
    return { code: 'unsupported' }
  if (formCheckIssue(constraint)) return { code: 'unsupported' }
  if (constraint.type === 'flagConstants' && constraint.thresh == null)
    return { code: 'required', parameter: 'thresh' }
  for (const key of ['min', 'max', 'thresh', 'min_residuals']) {
    const value = constraint[key]
    if (value != null && (typeof value !== 'number' || !Number.isFinite(value)))
      return { code: 'number', parameter: key }
  }
  if (
    constraint.min != null &&
    constraint.max != null &&
    constraint.min > constraint.max
  )
    return { code: 'range' }
  if (constraint.thresh != null && constraint.thresh < 0)
    return { code: 'nonnegative', parameter: 'thresh' }
  if (
    ['flagConstants', 'flagJumps', 'flagByVariance'].includes(
      constraint.type
    ) &&
    constraint.window == null
  )
    return { code: 'window' }
  if (
    constraint.window != null &&
    (typeof constraint.window !== 'string' ||
      !/^\s*\d+\s*(s|min|h|d)\s*$/i.test(constraint.window) ||
      Number.parseInt(constraint.window) <= 0)
  )
    return { code: 'window' }
  for (const key of ['maxna', 'maxna_group', 'min_periods']) {
    const value = constraint[key]
    const minimum =
      key === 'min_periods' && constraint.type !== 'flagJumps' ? 1 : 0
    if (
      value != null &&
      (typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value < minimum)
    )
      return { code: 'integer', parameter: key }
  }
  if (
    constraint.method != null &&
    !['standard', 'modified'].includes(constraint.method)
  )
    return { code: 'method' }
  return null
}

/**
 * Typed properties for the server. With `originalConstraints` (an edit), the
 * stored checks left untouched are kept even if the form could not create them.
 */
export function serializeDatastreamProperties(
  items: KeyValueItem[],
  originalConstraints?: string
): Record<string, unknown> {
  const entries: [string, unknown][] = []
  const seen = new Set<string>()
  for (const item of items) {
    const key = item.key.trim()
    if (!key && !item.value.trim()) continue
    if (!key) fail('key')
    if (seen.has(key)) fail('duplicate', { key })
    seen.add(key)
    const value = propertyValue(item)
    if (
      ['samplingFrequency', 'acquisitionFrequency'].includes(key) &&
      value === ''
    )
      continue
    if (
      ['samplingFrequency', 'acquisitionFrequency'].includes(key) &&
      (typeof value !== 'string' || !fixedDuration(value))
    )
      fail('duration', { key })
    entries.push([key, value])
  }
  const properties = Object.fromEntries(entries)
  const current = stable(properties.constraints)
  let original: unknown
  try {
    original = JSON.parse(originalConstraints ?? 'null')
  } catch {
    original = undefined
  }
  if (properties.constraints !== undefined && current !== originalConstraints) {
    if (!Array.isArray(properties.constraints)) fail('array')
    const constraints = properties.constraints as unknown[]
    // Same bound as Edit/QC; a datastream already stored with more keeps them.
    if (
      constraints.length >
      Math.max(MAX_CHECKS, Array.isArray(original) ? original.length : 0)
    )
      fail('limit')
    constraints.forEach((constraint, index) => {
      const unchanged =
        Array.isArray(original) &&
        original.some((stored) => stable(stored) === stable(constraint))
      if (unchanged) return
      const issue = constraintProblem(constraint)
      if (issue) throw new MetadataError({ ...issue, slot: index + 1 })
    })
  }
  return properties
}
export function metadataIssue(
  items: KeyValueItem[],
  original?: string
): MetadataIssue | null {
  try {
    serializeDatastreamProperties(items, original)
    return null
  } catch (error) {
    return error instanceof MetadataError ? error.issue : { code: 'json' }
  }
}
