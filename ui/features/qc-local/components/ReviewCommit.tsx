'use client'

import Button from '@/features/qc/components/QcButton'
import { formatObservationTime } from '@/features/qc/lib/timezone'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  OPERATION_MESSAGE_BYTES,
  operationMessageStatus,
} from '../lib/commitMessages'
import type { UploadStatus } from '../lib/persistence'

export type CommitSummary = {
  counts: Record<string, number>
  readiness: Record<string, boolean>
  payloadErrors: { id: string | null; reason: string }[]
  primary: { id: string; sourceId: string; name: string }
  interval?: string[]
  revision: number
  operations: number
}
type Group = {
  id: number
  message: string
  count: number
  percentage: number
  valid: boolean
}
type Operation = {
  id: number
  operation: string
  message: string
  count: number
}
type Observation = {
  idToken: string | null
  original: Record<string, string>
  draft: Record<string, string>
  commitMessage: string
}
export type CommitPage<T> = {
  rows: T[]
  offset: number
  total: number
  revision: number
}
export type CommitGroups = CommitPage<Group>
export type CommitOperations = CommitPage<Operation>
export type CommitObservations = CommitPage<Observation>

function MessageEditor({
  operation,
  disabled,
  onSave,
}: {
  operation: Operation
  disabled: boolean
  onSave: (id: number, text: string) => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(operation.message)
  const status = operationMessageStatus(text)
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-default-200 py-2 text-xs">
      <span>
        #{operation.id + 1} · {operation.operation} ·{' '}
        {operation.count.toLocaleString()} {t('qc.local.commit_observations')}
      </span>
      <label className="min-w-48 flex-1">
        <span className="sr-only">{t('qc.local.operation_message')}</span>
        <input
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded border border-default-200 bg-content1 px-2 py-1"
        />
      </label>
      <span className={status.valid ? 'text-default-500' : 'text-danger'}>
        {status.bytes}/{OPERATION_MESSAGE_BYTES} {t('qc.local.message_bytes')}
        {status.error
          ? ` · ${t(`qc.local.message_error_${status.error}`)}`
          : ''}
      </span>
      <Button
        size="sm"
        variant="flat"
        isDisabled={disabled || !status.valid || text === operation.message}
        onPress={() => onSave(operation.id, text)}
      >
        {t('general.save')}
      </Button>
    </div>
  )
}

export default function ReviewCommit({
  summary,
  upload,
  onCommit,
  onStop,
  onFinishUpload,
  groups,
  operations,
  observations,
  disabled,
  utcOffset,
  onRequest,
  onExport,
}: {
  upload?: UploadStatus | null
  onCommit?: (
    mode: 'start' | 'resume' | 'retry' | 'reconcile',
    options?: { allow_pending: boolean; acknowledge_race: boolean }
  ) => void
  onStop?: () => void
  onFinishUpload?: () => void
  summary: CommitSummary | null
  groups: CommitGroups | null
  operations: CommitOperations | null
  observations: CommitObservations | null
  disabled: boolean
  utcOffset: number
  onRequest: (type: string, payload?: Record<string, unknown>) => void
  onExport: (mode: 'modified' | 'complete') => void
}) {
  const { t } = useTranslation()
  const [group, setGroup] = useState<number | null>(null)
  const [intent, setIntent] = useState<
    'start' | 'resume' | 'retry' | 'reconcile' | null
  >(null)
  const [allowPending, setAllowPending] = useState(false)
  const [acknowledge, setAcknowledge] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (intent && !dialog.current?.open) dialog.current?.showModal()
    else if (!intent && dialog.current?.open) dialog.current.close()
  }, [intent])
  const confirm = (mode: 'start' | 'resume' | 'retry' | 'reconcile') => {
    setAllowPending(false)
    setAcknowledge(false)
    setIntent(mode)
  }

  const pages = (
    page: { offset: number; total: number } | null,
    method: string,
    extra: Record<string, unknown> = {}
  ) =>
    page && (
      <div className="flex items-center gap-2 text-xs">
        <Button
          size="sm"
          variant="flat"
          isDisabled={disabled || page.offset === 0}
          onPress={() =>
            onRequest(method, {
              ...extra,
              offset: Math.max(0, page.offset - 25),
              limit: 25,
            })
          }
        >
          {t('general.back')}
        </Button>
        <span>
          {page.total ? page.offset + 1 : 0}–
          {Math.min(page.offset + 25, page.total)} /{' '}
          {page.total.toLocaleString()}
        </span>
        <Button
          size="sm"
          variant="flat"
          isDisabled={disabled || page.offset + 25 >= page.total}
          onPress={() =>
            onRequest(method, { ...extra, offset: page.offset + 25, limit: 25 })
          }
        >
          {t('general.next')}
        </Button>
      </div>
    )
  const value = (token?: string) => token ?? '—'
  return (
    <section
      className="space-y-3 rounded-lg border border-default-200 bg-content1 px-4 py-3 text-sm"
      aria-label={t('qc.local.commit_title')}
    >
      <h2 className="text-base font-semibold">{t('qc.local.commit_title')}</h2>
      <p className="text-default-500">{t('qc.local.commit_no_writes')}</p>
      {!summary && !disabled && (
        <Button variant="flat" onPress={() => onRequest('prepare_commit')}>
          {t('qc.local.commit_title')}
        </Button>
      )}
      {upload && (
        <div
          className="space-y-2 rounded border border-default-200 p-2 text-xs"
          aria-label={t('qc.local.upload_title')}
        >
          <strong>
            {t('qc.local.upload_title')} ·{' '}
            {t(`qc.local.upload_phase_${upload.phase}`)}
          </strong>
          <progress
            className="h-2 w-full"
            max={100}
            value={upload.percentage}
          />
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {[
              'initial',
              'confirmed',
              'reconciled',
              'remaining',
              'safe',
              'failed',
              'uncertain',
              'conflicts',
            ].map((key) => (
              <span key={key}>
                {t(`qc.local.upload_${key}`)}:{' '}
                {Number(upload[key as keyof UploadStatus]).toLocaleString()}
              </span>
            ))}
          </div>
          <p>
            {upload.percentage.toFixed(1)}% ·{' '}
            {t('qc.local.upload_batches', {
              batch: upload.batch,
              total: upload.batches,
              groups: upload.completedGroups,
              groupTotal: upload.groups,
            })}
            {upload.group
              ? ` · ${t('qc.local.upload_group', { group: upload.group })} · ${upload.message}`
              : ''}
          </p>
          {upload.phase === 'preparing' && (
            <p>
              {t('qc.local.upload_preparing', {
                count: upload.prepared,
                total: upload.initial,
              })}
            </p>
          )}
          {upload.stopping && <p>{t('qc.local.upload_stopping')}</p>}
          {upload.error && (
            <p role="alert" className="break-words text-warning-700">
              {upload.error.slice(0, 2000)}
            </p>
          )}
          {!!upload.errors.length && (
            <details>
              <summary>{t('qc.local.upload_conflict_details')}</summary>
              {upload.errors.map((error, i) => (
                <p key={i}>
                  {error.id} · {error.reason}
                </p>
              ))}
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            {disabled &&
              upload.locked &&
              !['paused', 'closed', 'complete'].includes(upload.phase) && (
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={upload.stopping}
                  onPress={onStop}
                >
                  {t('qc.local.upload_stop')}
                </Button>
              )}
            {!disabled && upload.locked && (
              <>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!upload.safe}
                  onPress={() => confirm('resume')}
                >
                  {t('qc.local.upload_resume')}
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!upload.failed}
                  onPress={() => confirm('retry')}
                >
                  {t('qc.local.upload_retry')}
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!upload.uncertain && !upload.conflicts}
                  onPress={() => confirm('reconcile')}
                >
                  {t('qc.local.upload_reconcile')}
                </Button>
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={!!upload.uncertain}
                  onPress={onFinishUpload}
                >
                  {t('qc.local.upload_finish')}
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      <dialog
        ref={dialog}
        onClose={() => setIntent(null)}
        onCancel={() => setIntent(null)}
        className="fixed m-auto max-h-[85vh] w-[36rem] max-w-[calc(100vw-24px)] space-y-3 overflow-y-auto rounded-lg border border-default-200 bg-content1 p-4 text-sm text-foreground shadow-xl backdrop:bg-black/30"
      >
        {intent && summary && (
          <>
            <strong>
              {t(
                intent === 'reconcile'
                  ? 'qc.local.upload_reconcile'
                  : 'qc.local.upload_confirm'
              )}
            </strong>
            <p>
              {summary.primary.name} · {summary.primary.sourceId}/
              {summary.primary.id}
            </p>
            <p>
              {summary.interval
                ?.map((time) => formatObservationTime(time, utcOffset))
                .join(' — ')}
            </p>
            <p>
              {t('qc.local.upload_confirmation_counts', {
                count: upload?.locked
                  ? upload.remaining
                  : summary.counts.upload,
                groups: summary.counts.groups,
                batches: summary.counts.batches,
              })}
            </p>
            <p className="text-warning-700">
              {t(
                intent === 'reconcile'
                  ? 'qc.local.upload_reconcile_warning'
                  : 'qc.local.upload_write_warning'
              )}
            </p>
            <p>{t('qc.local.upload_concurrency_warning')}</p>
            {summary.counts.pending > 0 && intent !== 'reconcile' && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={allowPending}
                  onChange={(e) => setAllowPending(e.target.checked)}
                />
                {t('qc.local.upload_pending_confirmation', {
                  count: summary.counts.pending,
                })}
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={acknowledge}
                onChange={(e) => setAcknowledge(e.target.checked)}
              />
              {t(
                intent === 'reconcile'
                  ? 'qc.local.upload_reconcile_ack'
                  : 'qc.local.upload_race_ack'
              )}
            </label>
            <div className="flex gap-2">
              <Button
                color="primary"
                isDisabled={
                  !acknowledge ||
                  (intent !== 'reconcile' &&
                    !!summary.counts.pending &&
                    !allowPending)
                }
                onPress={() => {
                  const mode = intent
                  setIntent(null)
                  onCommit?.(mode, {
                    allow_pending: allowPending,
                    acknowledge_race: acknowledge,
                  })
                }}
              >
                {t('general.apply')}
              </Button>
              <Button variant="flat" onPress={() => setIntent(null)}>
                {t('general.cancel')}
              </Button>
            </div>
          </>
        )}
      </dialog>
      {summary && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded bg-default-50 p-3">
            <strong>
              {summary.primary.name} · {summary.primary.sourceId}/
              {summary.primary.id}
            </strong>
            <span>
              {summary.interval
                ?.map((time) => formatObservationTime(time, utcOffset))
                .join(' — ')}
            </span>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-default-200 pb-3">
            <strong className="text-lg text-primary">
              {t('qc.local.commit_upload')} ·{' '}
              {summary.counts.upload.toLocaleString()}
            </strong>
            {['total', 'unchanged', 'groups'].map((key) => (
              <span key={key}>
                {t(`qc.local.commit_${key}`)} ·{' '}
                {summary.counts[key].toLocaleString()}
              </span>
            ))}
          </div>
          {!!summary.payloadErrors.length && (
            <ul className="space-y-1 text-xs text-warning-700" role="alert">
              {summary.payloadErrors.map(({ id, reason }, index) => (
                <li key={index}>
                  {t('qc.local.commit_id')} {id ?? '—'} · {reason}
                </li>
              ))}
            </ul>
          )}
          <h3 className="font-semibold">{t('qc.local.commit_groups')}</h3>
          <div className="max-h-96 overflow-auto rounded border border-default-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-default-100">
                <tr>
                  {['message', 'observations', 'percentage'].map((key) => (
                    <th key={key} className="p-2">
                      {t(`qc.local.commit_${key}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups?.rows.map((row) => (
                  <tr key={row.id} className="border-t border-default-100">
                    <td
                      className={`p-2 ${row.valid ? '' : 'text-warning-700'}`}
                    >
                      <button
                        className="text-left underline decoration-dotted"
                        disabled={disabled}
                        onClick={() => {
                          setGroup(row.id)
                          onRequest('commit_observations', {
                            group: row.id,
                            offset: 0,
                            limit: 25,
                          })
                        }}
                      >
                        {row.message || t('qc.local.commit_missing_message')}
                      </button>
                    </td>
                    <td className="p-2">{row.count.toLocaleString()}</td>
                    <td className="p-2">{row.percentage.toFixed(2)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages(groups, 'commit_groups')}
          {observations && group !== null && (
            <>
              <h3 className="font-semibold">
                {t('qc.local.commit_group_observations')}
              </h3>
              <div className="max-h-96 overflow-auto rounded border border-default-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-default-100">
                    <tr>
                      {[
                        'id',
                        'time',
                        'original_result',
                        'final_result',
                        'original_quality',
                        'final_quality',
                        'message',
                      ].map((key) => (
                        <th key={key} className="whitespace-nowrap p-2">
                          {t(`qc.local.commit_${key}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {observations.rows.map((row, index) => (
                      <tr key={index} className="border-t border-default-100">
                        <td className="p-2 font-mono">{row.idToken}</td>
                        <td className="whitespace-nowrap p-2">
                          {formatObservationTime(
                            String(
                              JSON.parse(row.original.phenomenonTime ?? 'null')
                            ),
                            utcOffset
                          )}
                        </td>
                        <td className="p-2 font-mono">
                          {value(row.original.result)}
                        </td>
                        <td className="p-2 font-mono">
                          {value(row.draft.result)}
                        </td>
                        <td className="p-2 font-mono">
                          {value(row.original.resultQuality)}
                        </td>
                        <td className="p-2 font-mono">
                          {value(row.draft.resultQuality)}
                        </td>
                        <td className="p-2">{row.commitMessage}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pages(observations, 'commit_observations', { group })}
            </>
          )}
          <details>
            <summary className="cursor-pointer font-semibold">
              {t('qc.local.commit_edit_messages')}
            </summary>
            <p className="py-1 text-xs text-default-500">
              {t('qc.local.commit_edit_help')}
            </p>
            {operations?.rows.map((operation) => (
              <MessageEditor
                key={`${summary.revision}-${operation.id}`}
                operation={operation}
                disabled={disabled || !!upload?.locked}
                onSave={(id, text) =>
                  onRequest('edit_operation_message', {
                    operation_id: id,
                    text,
                  })
                }
              />
            ))}
            {pages(operations, 'commit_operations')}
          </details>
          <div className="flex flex-wrap gap-2">
            <Button
              color="primary"
              isDisabled={
                disabled ||
                !onCommit ||
                !!upload?.locked ||
                !summary.counts.upload ||
                !summary.readiness.projection ||
                !summary.readiness.messages ||
                !summary.readiness.payload
              }
              onPress={() => confirm('start')}
            >
              {t('qc.local.commit_button', { count: summary.counts.upload })}
            </Button>
            <Button
              variant="flat"
              isDisabled={disabled || !summary.counts.upload}
              onPress={() => onExport('modified')}
            >
              {t('qc.local.commit_export_modified')}
            </Button>
            <Button
              variant="flat"
              isDisabled={disabled || !summary.counts.total}
              onPress={() => onExport('complete')}
            >
              {t('qc.local.commit_export_complete')}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
