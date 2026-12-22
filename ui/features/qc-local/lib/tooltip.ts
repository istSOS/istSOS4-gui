import {
  VERDICT_COLORS,
  checkStatus,
  dataStatus,
  fitsMask,
  humanStatus,
  isMissing,
  maskVerdict,
  parseMask,
  rawText,
  slotState,
} from '@/features/qc/lib/bitmask'
import { rowValue } from '@/features/qc/lib/model'
import { qualityFlagDescription } from '@/features/qc/lib/qualityFlags'
import { formatObservationTime } from '@/features/qc/lib/timezone'
import type { Constraint, Drafts, QcRow } from '@/features/qc/lib/types'

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        character
      ]!
  )

/** Prefer either side of the point; on narrow charts use space above/below. */
export function tooltipPosition(
  point: number[],
  contentSize: number[],
  viewSize: number[]
): number[] {
  const [width, height] = contentSize
  const [viewWidth, viewHeight] = viewSize
  const gap = 16
  let x: number, y: number
  if (point[0] + width + gap <= viewWidth) {
    x = point[0] + gap
    y = point[1] - height / 2
  } else if (point[0] >= width + gap) {
    x = point[0] - width - gap
    y = point[1] - height / 2
  } else {
    x = point[0] - width / 2
    y =
      point[1] >= height + gap || point[1] > viewHeight / 2
        ? point[1] - height - gap
        : point[1] + gap
  }
  return [
    Math.max(0, Math.min(x, viewWidth - width)),
    Math.max(0, Math.min(y, viewHeight - height)),
  ]
}

/** Decimal tokens stay exact, including differences too small for Number. */
export function decimalDifference(
  draft: unknown,
  original: unknown
): string | null {
  function decimal(value: unknown) {
    if (typeof value !== 'number' && typeof value !== 'string') return null
    const match = String(value).match(
      /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i
    )
    if (!match) return null
    const digits = match[2] + (match[3] ?? '')
    const exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0)
    if (
      !Number.isSafeInteger(exponent) ||
      Math.abs(exponent) + digits.length > 1000
    )
      return null
    return {
      coefficient: BigInt((match[1] === '-' ? '-' : '') + digits),
      exponent,
    }
  }
  const a = decimal(draft),
    b = decimal(original)
  if (!a || !b) return null
  const exponent = Math.min(a.exponent, b.exponent)
  const difference =
    a.coefficient * BigInt(10) ** BigInt(a.exponent - exponent) -
    b.coefficient * BigInt(10) ** BigInt(b.exponent - exponent)
  if (!difference) return '0'
  const sign = difference < BigInt(0) ? '-' : '+'
  let digits = (difference < BigInt(0) ? -difference : difference).toString()
  if (exponent >= 0) return sign + digits + '0'.repeat(exponent)
  digits = digits.padStart(1 - exponent, '0')
  return (
    sign +
    `${digits.slice(0, exponent)}.${digits.slice(exponent)}`.replace(
      /\.?0+$/,
      ''
    )
  )
}

export function observationTooltip(
  row: QcRow,
  drafts: Drafts,
  constraints: Constraint[],
  encoded: boolean,
  originalEncoded: boolean,
  serviceMode: boolean,
  utcOffset: number,
  unit: string | undefined,
  t: (key: string) => string,
  proposedToken?: string
): string {
  // Synthetic separators have no exact observation to inspect.
  if (!/^\d+$/.test(row.key)) return ''
  const draft = rowValue(row, drafts)
  const count = constraints.length
  const quality = (raw: unknown, canDecode: boolean, stale: number[]) => {
    const description = qualityFlagDescription(raw, t)
    const verdict =
      canDecode && !serviceMode
        ? maskVerdict(raw, count, stale)
        : raw == null
          ? 'none'
          : 'unknown'
    return {
      mask:
        !serviceMode && canDecode && fitsMask(raw, count)
          ? parseMask(raw)
          : null,
      label: description || t(`qc.verdict.${verdict}`),
      color: VERDICT_COLORS[verdict],
      raw: rawText(raw),
    }
  }
  const original = quality(row.resultQuality, originalEncoded, [])
  const current = quality(draft.resultQuality, encoded, draft.staleSlots)
  const value = (raw: unknown) => escape(isMissing(raw) ? '—' : rawText(raw))
  const sameValue = rawText(row.result) === rawText(draft.result)
  // Observations chart tooltip look: grey 11px labels, values on the right.
  const line = (label: string, before: string, after = before) =>
    `<div style="display:flex;justify-content:space-between;gap:12px;font-size:11px;line-height:18px"><span style="color:#71717a">${escape(label)}</span><span style="text-align:right">${before === after ? after : `<span>${before}</span> → <strong style="text-decoration:underline">${after}</strong>`}</span></div>`
  const status = (label: string, color: string) =>
    `<span style="color:${color}">${escape(label)}</span>`
  const check = (mask: number | null, slot: number, stale: number[]) => {
    const state = mask === null ? null : slotState(mask, slot)
    const label = stale.includes(slot)
      ? t('qc.needs_check')
      : state === null
        ? t('qc.verdict.unknown')
        : t(`qc.${checkStatus(state)}`)
    const color = stale.includes(slot)
      ? VERDICT_COLORS.stale
      : state === 3
        ? VERDICT_COLORS.pass
        : state === 2
          ? VERDICT_COLORS.failed
          : VERDICT_COLORS.none
    return `<span aria-label="${escape(label)}" style="color:${color}">${state === 3 && !stale.includes(slot) ? '✓' : state === 2 && !stale.includes(slot) ? '×' : '·'} ${escape(label)}</span>`
  }
  const suffix = unit
    ? `<span style="margin-left:4px;font-size:11px;font-weight:400;color:#71717a">${escape(unit)}</span>`
    : ''
  // Header as in the observations chart: value large, time on the right.
  let html = `<div style="max-width:300px;white-space:normal;overflow-wrap:anywhere;font-size:12px;line-height:20px;color:#11181c;font-variant-numeric:tabular-nums"><div style="display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding-bottom:4px;margin-bottom:4px;border-bottom:1px solid #e4e4e7"><strong style="font-size:14px">${value(draft.result)}${suffix}</strong><time style="font-size:11px;color:#71717a">${escape(formatObservationTime(row.time, utcOffset).replaceAll('T', ' '))}</time></div>`
  if (!sameValue)
    html +=
      line(t('qc.original'), value(row.result) + suffix) +
      line(
        'Δ',
        escape(
          isMissing(row.result) || isMissing(draft.result)
            ? '—'
            : (decimalDifference(draft.result, row.result) ?? '—')
        ) + suffix
      )
  if (proposedToken !== undefined)
    html += line(
      t('qc.workflow.proposed'),
      escape(
        proposedToken === 'null'
          ? '—'
          : proposedToken.startsWith('"')
            ? String(JSON.parse(proposedToken))
            : proposedToken
      )
    )
  if (original.raw !== current.raw || original.label !== current.label)
    html += `<div style="font-size:11px;line-height:18px;color:#71717a">${escape(t('qc.original'))} → ${escape(t('qc.draft'))}</div>`
  html += line(
    t('qc.quality'),
    status(original.label, original.color),
    status(current.label, current.color)
  )
  if (!serviceMode && (encoded || originalEncoded)) {
    constraints.forEach((constraint, index) => {
      html += line(
        `${index + 1} · ${t(`qc.workflow.tests.${constraint.type}`)}`,
        check(original.mask, index + 1, []),
        check(current.mask, index + 1, draft.staleSlots)
      )
    })
    const decode = (mask: number | null, kind: 'data' | 'human') =>
      escape(
        mask === null
          ? t('qc.verdict.unknown')
          : kind === 'data'
            ? t(`qc.data_state.${dataStatus(mask)}`)
            : t(`qc.${humanStatus(slotState(mask, count + 1))}`)
      )
    html += line(
      t('qc.data_state_label'),
      decode(original.mask, 'data'),
      decode(current.mask, 'data')
    )
    html += line(
      t('qc.human_review'),
      decode(original.mask, 'human'),
      decode(current.mask, 'human')
    )
  }
  html += line(
    t('qc.local.raw_flags'),
    `<code>${escape(original.raw)}</code>`,
    `<code>${escape(current.raw)}</code>`
  )
  if (draft.qualityPending)
    html += line(t('qc.workflow.flag_pending'), escape(t('qc.explain.yes')))
  return html + '</div>'
}
