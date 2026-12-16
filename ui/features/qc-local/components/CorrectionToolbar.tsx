'use client'

import Button from '@/features/qc/components/QcButton'
import { VERDICT_COLORS, type Verdict } from '@/features/qc/lib/bitmask'
import {
  formatObservationTime,
  formatUtcOffset,
  fromOffsetInput,
  toOffsetInput,
} from '@/features/qc/lib/timezone'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  OPERATION_MESSAGE_BYTES,
  operationMessageStatus,
} from '../lib/commitMessages'
import type { ReferenceInfo } from '../lib/references'

type DurationParts = {
  days: number
  hours: number
  minutes: number
  seconds: string
}
type Anchor = {
  time: string
  value: string
  quality: Verdict
  pending: boolean
}
type Gap = { seconds: string; duration: DurationParts }
const DRIFT_MODELS = ['linear', 'exponential', 'quadratic'] as const
type DriftModel = (typeof DRIFT_MODELS)[number]
type DriftEndpoint =
  | { status: 'available'; draft: string; targeted: boolean; expected?: string }
  | { status: 'absent' | 'ambiguous' | 'missing' }
export type DriftDefinition = {
  key: string
  seconds?: string
  targets?: number
  segments?: number
  endpoints?: Record<'initial' | 'final', DriftEndpoint>
  difference?: string
  compensation?: string
  curve?: number[]
  low?: string
  high?: string
  error?: string
}
export type CorrectionPreview = {
  operation: string
  commitMessage: string
  parameters: Record<string, unknown>
  affected: number
  skipped: number
  reasons: Record<string, number>
  current: Record<string, number | null>
  proposed: Record<string, number | null>
  revalidation: number
  review?: {
    state: string
    scope: string
    targets: number
    pending: number
    overrides: number
    advance: boolean
    interval?: [string, string]
  }
  reference?: {
    method: string
    alignment: string
    matched: number
    unmatched: number
    eligibleInputs: number
    minInputs: number
    includePrimary: boolean
    qcPassedOnly: boolean
    references: {
      slot: string
      id: string
      sourceId: string
      name: string
      matched: number
      unmatched: number
      qualityCounts: Record<string, number>
      reasons: Record<string, number>
    }[]
    samples: {
      time: string | null
      inputs: {
        slot: string
        value: string | null
        quality: string
        reason: string | null
      }[]
      eligible: number
      proposed: string | null
      reason: string | null
    }[]
  }
  interpolation?: {
    anchorMode: 'automatic' | 'explicit'
    qcPassedOnly: boolean
    maxGap: Gap | null
    intervals: {
      left: Anchor | null
      right: Anchor | null
      gap: Gap | null
      reason: string | null
      count: number
    }[]
    omittedObservations: number
  }
  conservativeSlots: number[]
  skippedExamples?: {
    index: number
    idToken: string
    timeToken: string
    reason: string
  }[]
}
export default function CorrectionToolbar({
  mode = 'correction',
  references = [],
  selected,
  modified,
  disabled,
  utcOffset = 0,
  selectionInterval,
  selectionRevision,
  workspaceRevision,
  driftDefinition,
  onDriftDefinition,
  pending = 0,
  preview,
  onRequest,
}: {
  references?: ReferenceInfo[]
  mode?: 'correction' | 'review'
  selected: number
  modified: number
  disabled: boolean
  utcOffset?: number
  selectionInterval?: [string, string] | null
  selectionRevision?: number
  workspaceRevision?: number
  driftDefinition?: DriftDefinition | null
  onDriftDefinition?: (
    type: 'drift_definition',
    payload: Record<string, unknown>
  ) => void
  pending?: number
  preview: CorrectionPreview | null
  onRequest: (type: string, payload?: Record<string, unknown>) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<string | null>(null)
  const [value, setValue] = useState('0'),
    [a, setA] = useState('1'),
    [b, setB] = useState('0')
  const [referenceIds, setReferenceIds] = useState<string[]>([])
  const [alignment, setAlignment] = useState('exact')
  const [tolerance, setTolerance] = useState('')
  const [referenceGap, setReferenceGap] = useState('')
  const [includePrimary, setIncludePrimary] = useState(false)
  const [minInputs, setMinInputs] = useState('1')
  const [gap, setGap] = useState('')
  const [qcPassedOnly, setQcPassedOnly] = useState(false)
  const [driftStart, setDriftStart] = useState('')
  const [driftEnd, setDriftEnd] = useState('')
  const [driftModel, setDriftModel] = useState<DriftModel>('linear')
  const [initial, setInitial] = useState('0')
  const [final, setFinal] = useState('0')
  const [curvature, setCurvature] = useState('1')
  const [midpoint, setMidpoint] = useState('0')
  const useSelectedInterval = () => {
    setDriftStart(selectionInterval?.[0] ?? '')
    setDriftEnd(selectionInterval?.[1] ?? '')
  }
  const driftParameters = useMemo(
    () => ({
      start: driftStart,
      end: driftEnd,
      model: driftModel,
      initial,
      final,
      ...(driftModel === 'exponential' ? { curvature } : {}),
      ...(driftModel === 'quadratic' ? { midpoint } : {}),
    }),
    [driftStart, driftEnd, driftModel, initial, final, curvature, midpoint]
  )
  const driftKey = JSON.stringify([
    selectionRevision,
    workspaceRevision,
    driftParameters,
  ])
  const definition = driftDefinition?.key === driftKey ? driftDefinition : null
  useEffect(() => {
    if (
      open !== 'drift' ||
      !selected ||
      !driftStart ||
      !driftEnd ||
      !onDriftDefinition
    )
      return
    const timer = setTimeout(
      () =>
        onDriftDefinition('drift_definition', {
          key: driftKey,
          parameters: driftParameters,
        }),
      150
    )
    return () => clearTimeout(timer)
  }, [
    open,
    selected,
    driftStart,
    driftEnd,
    onDriftDefinition,
    driftKey,
    driftParameters,
  ])
  const [anchors, setAnchors] = useState<
    { left_time: string; right_time: string }[]
  >([])
  const [messageDraft, setMessageDraft] = useState<{
    preview: CorrectionPreview | null
    value: string
  } | null>(null)
  const commitMessage =
    messageDraft?.preview === preview
      ? messageDraft.value
      : (preview?.commitMessage ?? '')
  const commitStatus = operationMessageStatus(commitMessage)
  const [reviewConfirmed, setReviewConfirmed] =
    useState<CorrectionPreview | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal()
    else if (!open && dialog.current?.open) dialog.current.close()
  }, [open])
  const valid = (operation: string) =>
    [
      ...(operation === 'set'
        ? [value]
        : operation === 'offset'
          ? [b]
          : operation === 'calibrate'
            ? [a, b]
            : []),
    ].every((v) => v.trim() !== '' && Number.isFinite(Number(v)))
  const label = (key: string) => t(`qc.local.correction_${key}`)
  const durationText = (duration: DurationParts) =>
    Object.entries(duration)
      .filter(([, value]) => value !== 0 && value !== '0')
      .map(([unit, value]) => `${value} ${t(`qc.local.duration_${unit}`)}`)
      .join(' ') || `0 ${t('qc.local.duration_seconds')}`
  const anchorView = (anchor: Anchor | null, side: 'left' | 'right') => (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="font-medium">{t(`qc.local.anchor_${side}_time`)}:</span>
      {anchor ? (
        <>
          <time>{formatObservationTime(anchor.time, utcOffset)}</time>
          <span className="break-all font-mono">
            {t('qc.value')}: {anchor.value}
          </span>
          <span style={{ color: VERDICT_COLORS[anchor.quality] }}>
            {t(`qc.verdict.${anchor.quality}`)}
          </span>
          {anchor.pending && (
            <span className="text-warning-700">
              {t('qc.local.anchor_pending')}
            </span>
          )}
        </>
      ) : (
        <span>{t('qc.local.anchor_unavailable')}</span>
      )}
    </div>
  )
  return (
    <section
      className="space-y-2 rounded-lg border border-default-200 bg-content1 px-4 py-2 text-xs"
      aria-label={t(
        mode === 'review' ? 'qc.human_review' : 'qc.local.corrections'
      )}
    >
      {mode === 'review' ? (
        <div className="flex flex-wrap items-center gap-2">
          <strong>{t('qc.human_review')}</strong>
          <span>
            {selected.toLocaleString()} {t('qc.selected')}
          </span>
          {['accepted', 'rejected', 'not_reviewed'].map((state) => (
            <Button
              key={state}
              size="sm"
              variant="flat"
              isDisabled={disabled || !selected}
              onPress={() =>
                onRequest('correction_preview', {
                  operation: 'human_review',
                  parameters: { state, scope: 'selected' },
                })
              }
            >
              {t(`qc.local.review_${state}`)}
            </Button>
          ))}
          {['automatic_passed', 'all_non_missing'].map((scope) => (
            <Button
              key={scope}
              size="sm"
              variant="flat"
              isDisabled={disabled}
              onPress={() =>
                onRequest('correction_preview', {
                  operation: 'human_review',
                  parameters: {
                    state: 'accepted',
                    scope,
                    advance: false,
                  },
                })
              }
            >
              {t(`qc.local.review_${scope}`)}
            </Button>
          ))}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <strong>{t('qc.local.corrections')}</strong>
          <span>
            {selected.toLocaleString()} {t('qc.selected')} ·{' '}
            {modified.toLocaleString()} {t('qc.local.modified')} ·{' '}
            {pending.toLocaleString()} {t('qc.local.requires_revalidation')}
          </span>
          {[
            'set',
            'offset',
            'calibrate',
            'interpolate',
            'drift',
            'missing',
            'reject',
            'restore',
          ].map((operation) => (
            <Button
              key={operation}
              size="sm"
              variant="flat"
              isDisabled={disabled || !selected}
              onPress={() => {
                if (operation === 'drift') useSelectedInterval()
                setOpen(operation)
              }}
            >
              {label(operation)}
            </Button>
          ))}
          <Button
            size="sm"
            variant="flat"
            isDisabled={disabled || !selected || !references.length}
            onPress={() => {
              setReferenceIds(references.slice(0, 1).map((ref) => ref.slot))
              setOpen('reference_replace')
            }}
          >
            {t('qc.local.reference_correction')}
          </Button>
          <Button
            size="sm"
            variant="light"
            color="danger"
            isDisabled={disabled}
            onPress={() => setOpen('reset')}
          >
            {t('qc.local.reset_workspace')}
          </Button>
          <dialog
            ref={dialog}
            onClose={() => setOpen(null)}
            onCancel={() => setOpen(null)}
            aria-label={
              open === 'reset'
                ? t('qc.local.reset_workspace')
                : label(open ?? 'set')
            }
            className="fixed m-auto max-h-[85vh] overflow-y-auto w-96 max-w-[calc(100vw-24px)] rounded-lg border border-default-200 bg-content1 p-4 text-foreground shadow-xl backdrop:bg-black/30"
          >
            {open === 'reset' ? (
              <div className="space-y-3 text-sm">
                <strong>{t('qc.local.reset_workspace')}</strong>
                <p>{t('qc.local.confirm_reset')}</p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="flat"
                    onPress={() => setOpen(null)}
                  >
                    {t('general.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    color="danger"
                    onPress={() => {
                      setOpen(null)
                      onRequest('reset_workspace', { confirmed: true })
                    }}
                  >
                    {t('general.reset')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-sm">
                <strong>{label(open ?? 'set')}</strong>
                <p>
                  {open === 'offset'
                    ? 'y + b'
                    : open === 'calibrate'
                      ? 'a × y + b'
                      : label(open ?? 'set')}
                </p>
                {((open ?? 'set') === 'set'
                  ? [['value', value, setValue] as const]
                  : open === 'offset'
                    ? [['b', b, setB] as const]
                    : open === 'calibrate'
                      ? [['a', a, setA] as const, ['b', b, setB] as const]
                      : []
                ).map(([key, current, change]) => (
                  <label key={key} className="flex items-center gap-2">
                    {key}
                    <input
                      aria-label={key}
                      type="text"
                      inputMode="decimal"
                      className="w-40 rounded border border-default-200 bg-content1 p-2"
                      value={current}
                      onChange={(event) => change(event.target.value)}
                    />
                  </label>
                ))}
                {open?.startsWith('reference_') && (
                  <div className="space-y-2 text-xs">
                    <label className="flex flex-col gap-1">
                      {t('qc.local.reference_method')}
                      <select
                        value={open}
                        onChange={(e) => {
                          setOpen(e.target.value)
                          if (
                            [
                              'reference_replace',
                              'reference_calibrate',
                            ].includes(e.target.value)
                          )
                            setReferenceIds(referenceIds.slice(0, 1))
                        }}
                        className="rounded border border-default-200 bg-content1 p-2"
                      >
                        {[
                          'reference_replace',
                          'reference_calibrate',
                          'reference_mean',
                          'reference_median',
                        ].map((method) => (
                          <option key={method} value={method}>
                            {label(method)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {references.map((ref) => (
                      <label key={ref.slot} className="flex items-center gap-2">
                        <input
                          type={
                            open === 'reference_replace' ||
                              open === 'reference_calibrate'
                              ? 'radio'
                              : 'checkbox'
                          }
                          name="reference-input"
                          checked={referenceIds.includes(ref.slot)}
                          onChange={(e) =>
                            setReferenceIds(
                              open === 'reference_replace' ||
                                open === 'reference_calibrate'
                                ? [ref.slot]
                                : e.target.checked
                                  ? [...referenceIds, ref.slot]
                                  : referenceIds.filter((id) => id !== ref.slot)
                            )
                          }
                        />
                        {ref.name} · {ref.sourceId}/{ref.id} ({ref.unit})
                      </label>
                    ))}
                    <label className="flex flex-col gap-1">
                      {t('qc.local.reference_alignment')}
                      <select
                        value={alignment}
                        onChange={(e) => setAlignment(e.target.value)}
                        className="rounded border border-default-200 bg-content1 p-2"
                      >
                        {['exact', 'nearest', 'linear'].map((method) => (
                          <option key={method} value={method}>
                            {t(`qc.local.alignment_${method}`)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {alignment === 'nearest' && (
                      <label className="flex flex-col gap-1">
                        {t('qc.local.reference_tolerance')}
                        <input
                          value={tolerance}
                          onChange={(e) => setTolerance(e.target.value)}
                          inputMode="decimal"
                          className="rounded border border-default-200 bg-content1 p-2"
                        />
                      </label>
                    )}
                    {alignment === 'linear' && (
                      <label className="flex flex-col gap-1">
                        {t('qc.local.max_gap_seconds')}
                        <input
                          value={referenceGap}
                          onChange={(e) => setReferenceGap(e.target.value)}
                          placeholder={t('qc.local.no_gap_limit')}
                          inputMode="decimal"
                          className="rounded border border-default-200 bg-content1 p-2"
                        />
                      </label>
                    )}
                    {open === 'reference_calibrate' &&
                      (
                        [
                          ['factor', a, setA],
                          ['offset', b, setB],
                        ] as const
                      ).map(([key, current, change]) => (
                        <label key={key} className="flex flex-col gap-1">
                          {t(`qc.local.reference_${key}`)}
                          <input
                            value={current}
                            onChange={(e) => change(e.target.value)}
                            inputMode="decimal"
                            className="rounded border border-default-200 bg-content1 p-2"
                          />
                        </label>
                      ))}
                    {(open === 'reference_mean' ||
                      open === 'reference_median') && (
                        <>
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={includePrimary}
                              onChange={(e) =>
                                setIncludePrimary(e.target.checked)
                              }
                            />
                            {t('qc.local.reference_include_primary')}
                          </label>
                          <label className="flex flex-col gap-1">
                            {t('qc.local.reference_min_inputs')}
                            <input
                              value={minInputs}
                              onChange={(e) => setMinInputs(e.target.value)}
                              inputMode="numeric"
                              className="rounded border border-default-200 bg-content1 p-2"
                            />
                          </label>
                        </>
                      )}
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={qcPassedOnly}
                        onChange={(e) => setQcPassedOnly(e.target.checked)}
                      />
                      {t('qc.local.reference_passed_only')}
                    </label>
                    <p>{t('qc.local.reference_no_extrapolation')}</p>
                  </div>
                )}
                {(open === 'interpolate' || open === 'drift') && (
                  <div className="space-y-2 text-xs">
                    {open === 'interpolate' ? (
                      <>
                        <p>{t('qc.local.interpolation_help')}</p>
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={qcPassedOnly}
                            onChange={(e) => setQcPassedOnly(e.target.checked)}
                          />
                          {t('qc.local.anchors_passed_only')}
                        </label>
                        <label className="flex flex-col gap-1">
                          {t('qc.local.max_gap_seconds')}
                          <input
                            className="rounded border border-default-200 bg-content1 p-2"
                            aria-label={t('qc.local.max_gap_seconds')}
                            placeholder={t('qc.local.no_gap_limit')}
                            value={gap}
                            onChange={(e) => setGap(e.target.value)}
                            inputMode="decimal"
                          />
                        </label>
                        <p className="text-default-500">
                          {t('qc.local.anchor_gap_help')}
                        </p>
                        {anchors.map((pair, index) => (
                          <div
                            key={index}
                            className="space-y-1 border-t border-default-200 pt-1"
                          >
                            {(['left_time', 'right_time'] as const).map(
                              (key) => (
                                <label
                                  key={key}
                                  className="flex flex-col gap-1"
                                >
                                  {t(`qc.local.anchor_${key}`)} · UTC
                                  {formatUtcOffset(utcOffset)}
                                  <input
                                    type="datetime-local"
                                    step="0.001"
                                    className="rounded border border-default-200 bg-content1 p-1"
                                    value={toOffsetInput(pair[key], utcOffset)}
                                    onChange={(e) =>
                                      setAnchors(
                                        anchors.map((p, i) =>
                                          i === index
                                            ? {
                                              ...p,
                                              [key]: fromOffsetInput(
                                                e.target.value,
                                                utcOffset
                                              ),
                                            }
                                            : p
                                        )
                                      )
                                    }
                                  />
                                </label>
                              )
                            )}
                            <Button
                              size="sm"
                              variant="light"
                              onPress={() =>
                                setAnchors(
                                  anchors.filter((_, i) => i !== index)
                                )
                              }
                            >
                              {t('qc.local.remove_anchors')}
                            </Button>
                          </div>
                        ))}
                        <Button
                          size="sm"
                          variant="flat"
                          isDisabled={anchors.length >= 200}
                          onPress={() =>
                            setAnchors([
                              ...anchors,
                              { left_time: '', right_time: '' },
                            ])
                          }
                        >
                          {t('qc.local.add_anchors')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <p>{t('qc.local.drift_help')}</p>
                        <label className="flex flex-col gap-1">
                          {t('qc.drift_model')}
                          <select
                            className="rounded border border-default-200 bg-content1 p-1"
                            value={driftModel}
                            onChange={(event) =>
                              setDriftModel(event.target.value as DriftModel)
                            }
                          >
                            {DRIFT_MODELS.map((model) => (
                              <option key={model} value={model}>
                                {t(`qc.drift_${model}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {(
                          [
                            ['start', driftStart, setDriftStart],
                            ['end', driftEnd, setDriftEnd],
                          ] as const
                        ).map(([key, current, change]) => (
                          <label key={key} className="flex flex-col gap-1">
                            {t(`qc.local.drift_${key}`)} · UTC
                            {formatUtcOffset(utcOffset)}
                            <input
                              type="datetime-local"
                              step="0.001"
                              className="rounded border border-default-200 bg-content1 p-1"
                              value={toOffsetInput(current, utcOffset)}
                              title={
                                current
                                  ? formatObservationTime(current, utcOffset)
                                  : undefined
                              }
                              onChange={(e) =>
                                change(
                                  fromOffsetInput(e.target.value, utcOffset)
                                )
                              }
                            />
                          </label>
                        ))}
                        <Button
                          size="sm"
                          variant="flat"
                          isDisabled={!selectionInterval}
                          onPress={useSelectedInterval}
                        >
                          {t('qc.local.drift_use_selection')}
                        </Button>
                        {(
                          [
                            ['initial', initial, setInitial],
                            ['final', final, setFinal],
                            ...(driftModel === 'exponential'
                              ? [
                                [
                                  'curvature',
                                  curvature,
                                  setCurvature,
                                ] as const,
                              ]
                              : []),
                            ...(driftModel === 'quadratic'
                              ? [['midpoint', midpoint, setMidpoint] as const]
                              : []),
                          ] as const
                        ).map(([key, current, change]) => {
                          const endpoint =
                            key === 'initial' || key === 'final'
                              ? definition?.endpoints?.[key]
                              : undefined
                          return (
                            <div key={key} className="space-y-1">
                              <label className="flex flex-col gap-1">
                                {t(`qc.local.drift_${key}`)}
                                <input
                                  className="rounded border border-default-200 bg-content1 p-2"
                                  aria-label={t(`qc.local.drift_${key}`)}
                                  value={current}
                                  onChange={(e) => change(e.target.value)}
                                  inputMode="decimal"
                                />
                              </label>
                              {endpoint?.status === 'available' ? (
                                <p className="break-all tabular-nums">
                                  {t('qc.local.drift_endpoint_draft', {
                                    value: endpoint.draft,
                                  })}
                                  {' · '}
                                  {t('qc.local.drift_endpoint_expected', {
                                    value: endpoint.expected ?? '—',
                                  })}
                                  {!endpoint.targeted && (
                                    <>
                                      {' '}
                                      ·{' '}
                                      {t('qc.local.drift_endpoint_unselected')}
                                    </>
                                  )}
                                </p>
                              ) : (
                                endpoint && (
                                  <p className="text-warning-700">
                                    {t(
                                      `qc.local.drift_endpoint_${endpoint.status}`
                                    )}
                                  </p>
                                )
                              )}
                            </div>
                          )
                        })}
                        <div aria-live="polite">
                          {definition?.difference !== undefined && (
                            <p className="break-all tabular-nums">
                              {t('qc.local.drift_difference', {
                                value: definition.difference,
                              })}
                            </p>
                          )}
                          {definition?.seconds !== undefined && (
                            <p>
                              {t('qc.local.drift_duration', {
                                seconds: definition.seconds,
                              })}{' '}
                              ·{' '}
                              {t('qc.local.drift_targets', {
                                count: definition.targets,
                              })}
                            </p>
                          )}
                          {definition?.error && (
                            <p className="text-danger">{definition.error}</p>
                          )}
                          {(definition?.segments ?? 0) > 1 && (
                            <p className="text-warning-700">
                              {t('qc.local.drift_discontinuous')}
                            </p>
                          )}
                        </div>
                        <div className="space-y-1">
                          <Button
                            size="sm"
                            variant="flat"
                            isDisabled={
                              disabled || definition?.compensation === undefined
                            }
                            onPress={() => {
                              if (definition?.compensation === undefined) return
                              setInitial('0')
                              setFinal(definition.compensation)
                            }}
                          >
                            {t('qc.local.drift_compensate')}
                          </Button>
                          <p>{t('qc.local.drift_compensation_help')}</p>
                        </div>
                        {definition?.curve && (
                          <figure className="rounded border border-default-200 p-2">
                            <figcaption className="flex flex-wrap justify-between gap-x-2">
                              <span className="font-medium">
                                {t('qc.local.drift_curve_preview')}
                              </span>
                              <span className="tabular-nums">
                                {definition.low === definition.high
                                  ? definition.low
                                  : `${definition.low} … ${definition.high}`}
                              </span>
                            </figcaption>
                            <svg
                              viewBox="0 0 320 60"
                              className="my-1 h-16 w-full text-primary"
                              role="img"
                              aria-label={t('qc.local.drift_curve_range', {
                                low: definition.low,
                                high: definition.high,
                              })}
                            >
                              <path
                                d="M 2 2 V 58 H 318"
                                fill="none"
                                stroke="currentColor"
                                opacity=".3"
                              />
                              <polyline
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                points={definition.curve
                                  .map(
                                    (y, index, curve) =>
                                      `${2 + (316 * index) / (curve.length - 1)},${56 - 52 * y}`
                                  )
                                  .join(' ')}
                              />
                            </svg>
                            <div className="flex justify-between">
                              <span>{t('qc.local.drift_start')}</span>
                              <span>{t('qc.local.drift_end')}</span>
                            </div>
                          </figure>
                        )}
                      </>
                    )}
                  </div>
                )}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    color="primary"
                    isDisabled={
                      disabled ||
                      !selected ||
                      !valid(open ?? 'set') ||
                      (open === 'drift' &&
                        (!definition?.curve || !definition.targets))
                    }
                    onPress={() => {
                      const operation = open ?? 'set'
                      setOpen(null)
                      onRequest('correction_preview', {
                        operation,
                        parameters: operation.startsWith('reference_')
                          ? {
                            references: referenceIds,
                            alignment,
                            tolerance_seconds: tolerance,
                            max_gap_seconds: referenceGap.trim()
                              ? referenceGap
                              : null,
                            include_primary:
                              ['reference_mean', 'reference_median'].includes(
                                operation
                              ) && includePrimary,
                            min_inputs: minInputs,
                            qc_passed_only: qcPassedOnly,
                            factor: a,
                            offset: b,
                          }
                          : operation === 'interpolate'
                            ? {
                              max_gap_seconds: gap.trim() ? gap : null,
                              qc_passed_only: qcPassedOnly,
                              anchors,
                            }
                            : operation === 'drift'
                              ? driftParameters
                              : { value, a, b },
                      })
                    }}
                  >
                    {t('qc.local.preview_correction')}
                  </Button>
                  <Button
                    size="sm"
                    variant="flat"
                    onPress={() => setOpen(null)}
                  >
                    {t('general.cancel')}
                  </Button>
                </div>
              </div>
            )}
          </dialog>
        </div>
      )}
      {preview && (
        <div
          role="status"
          className="space-y-1 border-t border-default-200 pt-2"
        >
          <strong>
            {t('qc.local.preview_correction')} · {label(preview.operation)}
          </strong>
          {preview.review && (
            <div className="space-y-1">
              {!!preview.review.overrides && (
                <label className="flex items-center gap-2 text-warning-700">
                  <input
                    type="checkbox"
                    checked={reviewConfirmed === preview}
                    onChange={(e) =>
                      setReviewConfirmed(e.target.checked ? preview : null)
                    }
                  />
                  {t('qc.local.review_override_confirmation', {
                    count: preview.review.overrides,
                  })}
                </label>
              )}
            </div>
          )}
          {preview.reference && (
            <div className="space-y-1 text-xs">
              <p>
                {t(`qc.local.alignment_${preview.reference.alignment}`)} ·{' '}
                {t('qc.local.reference_matches', {
                  matched: preview.reference.matched,
                  unmatched: preview.reference.unmatched,
                  inputs: preview.reference.eligibleInputs,
                  min: preview.reference.minInputs,
                })}
              </p>
              <p>
                {t(
                  preview.reference.includePrimary
                    ? 'qc.local.reference_primary_included'
                    : 'qc.local.reference_primary_excluded'
                )}{' '}
                ·{' '}
                {t(
                  preview.reference.qcPassedOnly
                    ? 'qc.local.reference_passed_only'
                    : 'qc.local.reference_finite'
                )}
              </p>
              {preview.reference.references.map((ref) => (
                <div
                  key={ref.slot}
                  className="rounded border border-default-200 p-1"
                >
                  <strong>
                    {ref.name} · {ref.sourceId}/{ref.id}
                  </strong>{' '}
                  ·{' '}
                  {t('qc.local.reference_matches', {
                    matched: ref.matched,
                    unmatched: ref.unmatched,
                    inputs: ref.matched,
                    min: 1,
                  })}
                  <p>
                    {Object.entries(ref.qualityCounts)
                      .map(
                        ([quality, count]) =>
                          `${quality === 'mixed' ? t('qc.local.reference_mixed_quality') : t(`qc.verdict.${quality}`)}: ${count}`
                      )
                      .join(' · ')}
                  </p>
                  <p>
                    {Object.entries(ref.reasons)
                      .map(
                        ([reason, count]) =>
                          `${t(`qc.local.skip_${reason}`)}: ${count}`
                      )
                      .join(' · ')}
                  </p>
                </div>
              ))}
              <details>
                <summary>{t('qc.local.reference_sample_preview')}</summary>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {preview.reference.samples.map((sample, index) => (
                    <p key={index}>
                      {sample.time
                        ? formatObservationTime(sample.time, utcOffset)
                        : '—'}{' '}
                      ·{' '}
                      {sample.inputs
                        .map(
                          (input) =>
                            `${input.slot}: ${input.value ?? '—'} (${input.reason ? t(`qc.local.skip_${input.reason}`) : input.quality === 'mixed' ? t('qc.local.reference_mixed_quality') : t(`qc.verdict.${input.quality}`)})`
                        )
                        .join(' · ')}{' '}
                      → {sample.proposed ?? '—'}
                      {sample.reason
                        ? ` · ${t(`qc.local.skip_${sample.reason}`)}`
                        : ''}
                    </p>
                  ))}
                </div>
              </details>
            </div>
          )}
          {preview.interpolation && (
            <div className="space-y-1 text-xs">
              <p>
                {t(
                  preview.interpolation.anchorMode === 'explicit'
                    ? 'qc.local.anchors_manual'
                    : preview.interpolation.qcPassedOnly
                      ? 'qc.local.anchors_passed'
                      : 'qc.local.anchors_nearest'
                )}
              </p>
              <p>
                {t('qc.local.anchor_max_gap')}:{' '}
                {preview.interpolation.maxGap
                  ? durationText(preview.interpolation.maxGap.duration)
                  : t('qc.local.no_gap_limit')}
              </p>
              <div className="max-h-60 space-y-1 overflow-y-auto">
                {preview.interpolation.intervals.map((item, index) => (
                  <div
                    key={index}
                    className="space-y-0.5 rounded border border-default-200 p-2"
                  >
                    <p>{t('qc.local.anchor_targets', { count: item.count })}</p>
                    {anchorView(item.left, 'left')}
                    {anchorView(item.right, 'right')}
                    {item.gap && (
                      <p>
                        {t('qc.local.anchor_actual_gap')}:{' '}
                        {durationText(item.gap.duration)}
                      </p>
                    )}
                    {item.reason && (
                      <p className="text-warning-700">
                        {t(`qc.local.skip_${item.reason}`)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
              {preview.interpolation.omittedObservations > 0 && (
                <p>
                  {t('qc.local.anchor_summary_omitted', {
                    count: preview.interpolation.omittedObservations,
                  })}
                </p>
              )}
            </div>
          )}
          {!!preview.skippedExamples?.length && (
            <details className="text-xs">
              <summary className="cursor-pointer">
                {t('qc.local.skipped_examples')}
              </summary>
              <ul className="max-h-32 overflow-y-auto">
                {preview.skippedExamples.map((example) => (
                  <li key={example.index}>
                    {formatObservationTime(
                      String(JSON.parse(example.timeToken)),
                      utcOffset
                    )}{' '}
                    · {example.idToken} · {t(`qc.local.skip_${example.reason}`)}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!preview.review && (
            <p>
              {t('qc.local.value_statistics')} ·{' '}
              {['min', 'max', 'mean']
                .map(
                  (key) =>
                    `${key}: ${preview.current[key] ?? '—'} → ${preview.proposed[key] ?? '—'}`
                )
                .join(' · ')}
            </p>
          )}
          {!!preview.conservativeSlots.length && (
            <p className="text-warning-700">
              {t('qc.local.conservative_invalidation', {
                slots: preview.conservativeSlots.join(', '),
              })}
            </p>
          )}
          <label className="flex flex-col gap-1">
            {t('qc.local.operation_message')}
            <textarea
              rows={2}
              aria-label={t('qc.local.operation_message')}
              className="w-full rounded border border-default-200 bg-content1 px-2 py-1 text-sm"
              value={commitMessage}
              disabled={disabled}
              onChange={(event) =>
                setMessageDraft({ preview, value: event.target.value })
              }
              required
            />
          </label>
          <p
            aria-live="polite"
            className={commitStatus.error ? 'text-danger' : 'text-default-500'}
          >
            {commitStatus.bytes}/{OPERATION_MESSAGE_BYTES}{' '}
            {t('qc.local.message_bytes')}
            {commitStatus.error
              ? ` · ${t(`qc.local.message_error_${commitStatus.error}`)}`
              : ''}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              color="primary"
              isDisabled={
                disabled ||
                (!preview.affected && !preview.review?.advance) ||
                !commitStatus.valid ||
                (!!preview.review?.overrides && reviewConfirmed !== preview)
              }
              onPress={() =>
                onRequest('apply_correction', { commit_message: commitMessage })
              }
            >
              {t('general.apply')}
            </Button>
            <Button
              size="sm"
              variant="flat"
              isDisabled={disabled}
              onPress={() => onRequest('discard_correction')}
            >
              {t('general.cancel')}
            </Button>
          </div>
        </div>
      )}
    </section>
  )
}
