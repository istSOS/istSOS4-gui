'use client'

import { useTranslation } from 'react-i18next'

import { VERDICT_COLORS, maskVerdict, rawText } from '../../qc/lib/bitmask'
import { qualityFlagDescription } from '../../qc/lib/qualityFlags'

export default function QualityBadge({
  quality,
  count,
  stale = [],
  compact = false,
}: {
  quality: unknown
  count: number
  stale?: number[]
  compact?: boolean
}) {
  const { t } = useTranslation()
  const description = qualityFlagDescription(quality, t)
  // Catalogue (legacy) codes: same badge, grey dot, their description; the
  // full text is in the info card next to it.
  const verdict = description ? 'unknown' : maskVerdict(quality, count, stale)
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] leading-4 ${compact ? '' : 'rounded border border-default-200 bg-content1 px-1.5 py-0.5'}`}
    >
      <span
        className={`size-2 ${compact ? 'rounded-full' : 'rounded-sm'}`}
        style={{ background: VERDICT_COLORS[verdict] }}
      />
      {description ? (
        <span className="max-w-40 truncate">{description}</span>
      ) : (
        t(`qc.verdict.${verdict}`)
      )}{' '}
      <code className="opacity-60">{rawText(quality)}</code>
      {!description && !!stale.length && verdict !== 'stale' && (
        <span className="text-warning-700">· {t('qc.needs_check')}</span>
      )}
    </span>
  )
}
