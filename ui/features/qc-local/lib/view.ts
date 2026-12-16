import {
  type QualityConstraint,
  type QualityMode,
  qualityClassOf,
} from '@/features/observations/lib/resultQuality'
import {
  fitsMask,
  humanStatus,
  maskVerdict,
  parseMask,
  setSlot,
  slotState,
} from '@/features/qc/lib/bitmask'
import { failedChecks, needsAttention } from '@/features/qc/lib/checks'
import type { Drafts, QcRow } from '@/features/qc/lib/types'

import { phenomenonTimeTimestamp } from '@/lib/phenomenonTime'

export type ExactFields = Record<string, string>

export function tableSelectionRange(
  visibleRows: readonly Pick<QcRow, 'key'>[],
  anchor: string | null,
  key: string
): string[] {
  const start = visibleRows.findIndex((row) => row.key === anchor)
  const end = visibleRows.findIndex((row) => row.key === key)
  return start < 0 || end < 0
    ? [key]
    : visibleRows
        .slice(Math.min(start, end), Math.max(start, end) + 1)
        .map((row) => row.key)
}

/** Numeric/object tokens stay textual for exact display, including large IDs. */
function exactValue(token?: string): unknown {
  if (token === undefined) return undefined
  const value = JSON.parse(token)
  return typeof value === 'number' ||
    (typeof value === 'object' && value !== null)
    ? token
    : value
}

export function exactRow(fields: ExactFields, index: number): QcRow {
  const time = String(exactValue(fields.phenomenonTime) ?? '')
  return {
    key: String(index),
    id: String(exactValue(fields['@iot.id'] ?? fields.id) ?? ''),
    time,
    ts: phenomenonTimeTimestamp(time) ?? NaN,
    result: exactValue(fields.result),
    resultQuality: exactValue(fields.resultQuality),
    scope: 'window',
  }
}

export function classifyQuality(
  values: [number, string][],
  constraints: QualityConstraint[] | null,
  mode: QualityMode
) {
  const count = constraints?.length ?? 0
  const encoded = mode === 'bitmask' && constraints !== null && count <= 4
  return values.map(([code, token]) => {
    const raw = JSON.parse(token)
    const draft = { result: 1, resultQuality: raw, staleSlots: [] }
    const label = qualityClassOf(raw, constraints, mode)
    const mask = encoded && fitsMask(raw, count) ? parseMask(raw) : null
    return [
      code,
      label,
      {
        pending: needsAttention(draft, count, encoded),
        pendingMissing: needsAttention(
          { ...draft, result: null },
          count,
          encoded
        ),
        failed: failedChecks(draft, count, encoded, mode === 'service'),
        passed: label === 'pass',
        automaticPassed:
          count > 0 &&
          encoded &&
          mask !== null &&
          Array.from({ length: count }, (_, index) =>
            slotState(mask, index + 1)
          ).every((state) => state === 3),
        accepted: label === 'accepted',
        rejected: label === 'rejected',
        not_reviewed:
          encoded &&
          (raw == null ||
            (mask !== null &&
              humanStatus(slotState(mask, count + 1)) === 'not_reviewed')),
        review: encoded
          ? raw == null
            ? 'not_reviewed'
            : mask === null
              ? 'unknown'
              : humanStatus(slotState(mask, count + 1))
          : 'unknown',
        automaticLabel:
          mask !== null
            ? maskVerdict(setSlot(mask, count + 1, 0), count)
            : label,
        automaticStaleLabel:
          mask !== null
            ? maskVerdict(setSlot(mask, count + 1, 0), count, [1])
            : label,
        mask,
        staleLabel:
          mode === 'bitmask' && constraints !== null
            ? maskVerdict(raw, count, [1])
            : label,
      },
    ]
  })
}

export function chartRows(
  points: [number, number | null, number?][],
  observations: [number, ExactFields, boolean][]
) {
  const rows = new Map(
    observations.map(([index, fields]) => [index, exactRow(fields, index)])
  )
  return points.map(
    ([ts, value, index], i): QcRow =>
      rows.get(index!) ?? {
        key: `gap-${i}`,
        id: '',
        ts,
        time: new Date(ts).toISOString(),
        result: value,
        resultQuality: null,
        scope: 'window',
      }
  )
}

export function boundedDrafts(
  rows: QcRow[],
  payload: Record<
    string,
    {
      qualityPending?: boolean
      resultToken?: string
      resultQualityToken: string
      staleSlots: number[]
      outcomes: { slot: number; state: number; reason: string }[]
    }
  > = {}
): Drafts {
  const drafts: Drafts = {}
  for (const row of rows) {
    const draft = payload[row.key]
    if (draft)
      drafts[row.key] = {
        result:
          draft.resultToken === undefined
            ? row.result
            : exactValue(draft.resultToken),
        resultQuality: exactValue(draft.resultQualityToken),
        qualityPending: draft.qualityPending,
        staleSlots: draft.staleSlots,
        outcomes: draft.outcomes,
      }
  }
  return drafts
}

export const observationFilters = [
  'all',
  'changed',
  'selected',
  'pending',
  'failed',
  'passed',
  'accepted',
  'rejected',
  'not_reviewed',
] as const
export type ObservationFilter = (typeof observationFilters)[number]
export function filterLabelKey(filter: ObservationFilter) {
  return ['all', 'changed', 'selected', 'pending', 'failed'].includes(filter)
    ? `qc.workflow.filters.${filter}`
    : filter === 'passed'
      ? 'qc.verdict.pass'
      : `qc.${filter}`
}
