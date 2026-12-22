import { buildSourceColorMapWithOverrides } from './leafletDraw'
import { matchesMapFilterSearch } from './leafletMapHelpers'

import type { MapChecklistGroup } from '../components/MapChecklistFilter'

export type DatastreamEntry = {
  key: string
  name: string
  id?: string | number | null
  thing: string
  sourceKey: string
  sourceLabel: string
  /** More searchable text: property, sensor… */
  extra?: string
  selected: boolean
}

/** Datastream groups as the map's datastream filter shows them: by source,
 * coloured like the map, items "NAME (#id) · Thing". */
export function datastreamChecklistGroups(
  entries: DatastreamEntry[],
  search: string
): MapChecklistGroup[] {
  const colors = buildSourceColorMapWithOverrides([
    ...new Set(entries.map((entry) => entry.sourceKey)),
  ])
  const labelled = entries.map((entry) => {
    const id = entry.id == null ? '' : String(entry.id)
    return {
      entry,
      label: `${entry.name}${id && entry.name !== id ? ` (#${id})` : ''} · ${entry.thing}`,
    }
  })
  // The map's order: source, then label.
  labelled.sort(
    (a, b) =>
      a.entry.sourceLabel.localeCompare(b.entry.sourceLabel) ||
      a.label.localeCompare(b.label)
  )
  const groups = new Map<string, MapChecklistGroup>()
  for (const { entry, label } of labelled) {
    if (
      !matchesMapFilterSearch(
        `${label} ${entry.sourceLabel} ${entry.extra ?? ''}`,
        search
      )
    )
      continue
    const group = groups.get(entry.sourceKey) ?? {
      key: entry.sourceKey,
      label: entry.sourceLabel,
      color: colors.get(entry.sourceKey),
      items: [],
    }
    group.items.push({ key: entry.key, label, selected: entry.selected })
    groups.set(entry.sourceKey, group)
  }
  return [...groups.values()]
}
