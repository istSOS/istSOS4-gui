import {
  constraintsSignature,
  managedProperties,
  propertyValue,
} from './datastreamMetadata'

import type {
  DatastreamFormData,
  KeyValueItem,
} from '../components/wizard/types'
import type { ExistingOptionsMap } from '../components/wizard/utils'

export function measurementIssue(
  data: DatastreamFormData,
  options: ExistingOptionsMap,
  networkEnabled: boolean
): string | null {
  for (const field of ['name', 'description', 'observationType'] as const)
    if (!data[field].trim()) return field
  for (const entity of [
    'thing',
    'sensor',
    'observedProperty',
    ...(networkEnabled ? (['network'] as const) : []),
  ] as const) {
    if (!options[entity].some((option) => option.value === data[`${entity}Id`]))
      return `${entity}Id`
  }
  for (const key of ['name', 'symbol'])
    if (
      !data.unitOfMeasurement.some(
        (item) => item.key === key && item.value.trim()
      )
    )
      return 'unitOfMeasurement'
  return null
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
const value = (items: KeyValueItem[], key: string) => {
  const item = items.find((entry) => entry.key === key)
  try {
    return propertyValue(item)
  } catch {
    return item?.value
  }
}
export function datastreamChanges(
  before: DatastreamFormData,
  after: DatastreamFormData
): string[] {
  const changes = [
    'name',
    'description',
    'observationType',
    'thingId',
    'sensorId',
    'observedPropertyId',
    'networkId',
  ].filter((key) => before[key] !== after[key])
  const units = (data: DatastreamFormData) =>
    Object.fromEntries(
      data.unitOfMeasurement
        .filter((item) => item.key)
        .map((item) => [item.key, item.value])
    )
  if (stable(units(before)) !== stable(units(after)))
    changes.push('unitOfMeasurement')
  for (const key of managedProperties)
    if (
      key === 'constraints'
        ? constraintsSignature(before.properties) !==
          constraintsSignature(after.properties)
        : stable(value(before.properties, key)) !==
          stable(value(after.properties, key))
    )
      changes.push(key)
  const custom = (data: DatastreamFormData) =>
    Object.fromEntries(
      data.properties
        .filter((item) => item.key && !managedProperties.includes(item.key))
        .map((item) => [item.key, value(data.properties, item.key)])
    )
  if (stable(custom(before)) !== stable(custom(after))) changes.push('custom')
  return changes
}
