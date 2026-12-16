import type { PersistenceHttp } from '@/services/localQcPersistence'

export type UploadStatus = {
  locked: boolean
  phase: string
  initial: number
  confirmed: number
  reconciled: number
  remaining: number
  safe: number
  failed: number
  uncertain: number
  conflicts: number
  percentage: number
  groups: number
  completedGroups: number
  batch: number
  batches: number
  group: number | null
  message: string
  prepared: number
  error: string
  errors: { id: string; reason: string }[]
  stopping?: boolean
}
export type UploadControl = { stop: boolean }
type Rpc = (
  action: string,
  payload?: Record<string, unknown>
) => Promise<unknown> // bounded Worker protocol, never full dataset

type ReadResult = {
  read?: { filter: string; next?: string | null }
  ready?: boolean
  body?: string
  message?: string
  status: UploadStatus
  done?: boolean
  nextCursor?: number
}

/** Sequential HTTP orchestration only. Python decides conflicts, outcomes, retry safety and baselines. */
export async function runPersistence({
  mode,
  options,
  rpc,
  http,
  control,
  onStatus,
}: {
  mode: 'start' | 'resume' | 'retry' | 'reconcile'
  options?: { allow_pending: boolean; acknowledge_race: boolean }
  rpc: Rpc
  http: (payload: Record<string, unknown>) => Promise<PersistenceHttp>
  control: UploadControl
  onStatus: (state: UploadStatus) => void
}) {
  let status: UploadStatus | undefined
  const command = async (
    action: string,
    payload: Record<string, unknown> = {}
  ) => rpc(action, payload)
  const publish = (reply: unknown) => {
    const state = reply as UploadStatus
    status = state
    onStatus(state)
    return state
  }
  const read = async (result: ReadResult): Promise<ReadResult> => {
    try {
      while (result.read) {
        const response = await http({ action: 'read', ...result.read })
        if (response.status !== 200)
          return {
            status: publish(
              await command('read_failed', {
                error:
                  response.error ||
                  `Preflight/readback HTTP ${response.status}: ${response.text}`,
              })
            ),
          }
        result = (await command('read_page', {
          text: response.text,
        })) as ReadResult
        publish(result.status)
      }
      return result
    } catch (error) {
      return {
        status: publish(await command('read_failed', { error: String(error) })),
      }
    }
  }
  const stopped = async () => publish(await command('stop'))
  try {
    const metadata = await http({ action: 'metadata' })
    if (metadata.status !== 200) {
      const error =
        metadata.error ||
        `Datastream/permission check HTTP ${metadata.status}: ${metadata.text}`
      if (mode === 'start') throw new Error(error)
      return publish(await command('read_failed', { error }))
    }
    if (mode === 'start')
      publish(
        await command('begin', { ...options, metadata_text: metadata.text })
      )
    else publish(await command('configure', { metadata_text: metadata.text }))
    while (status!.phase === 'preparing') {
      if (control.stop) return stopped()
      publish(await command('validate_step'))
    }
    if (status!.phase === 'paused') return status!
    if (mode === 'retry' || mode === 'reconcile') {
      let cursor = 0
      while (true) {
        if (control.stop) return stopped()
        const batch = (await command('next', {
          purpose: mode === 'retry' ? 'retry' : 'reconcile',
          cursor,
        })) as ReadResult
        publish(batch.status)
        if (batch.done) break
        cursor = batch.nextCursor!
        const checked = await read(batch)
        if (mode === 'retry' && checked.status.error) return checked.status
      }
      if (mode === 'reconcile') {
        if (status!.remaining === 0) return publish(await command('finish'))
        return status!
      }
    }
    while (true) {
      if (control.stop) return stopped()
      const batch = (await command('next')) as ReadResult
      publish(batch.status)
      if (batch.done) {
        if (status!.remaining === 0) return publish(await command('finish'))
        return status!
      }
      const checked = await read(batch)
      if (!checked.ready) return checked.status
      if (control.stop) return stopped()
      publish(await command('sending'))
      let response: PersistenceHttp
      try {
        response = await http({
          action: 'patch',
          body: checked.body,
          message: checked.message,
        })
      } catch (error) {
        response = { status: null, text: '', error: String(error) }
      }
      let outcome = (await command('patch_result', {
        status: response.status,
        error: response.error || response.text,
      })) as ReadResult
      publish(outcome.status)
      if (outcome.read) outcome = await read(outcome)
      if (outcome.status.phase === 'paused') return outcome.status
    }
  } catch (error) {
    if (mode === 'start' && !status) throw error
    // Transport failures after 'sending' must remain ambiguous even if the server action response was lost.
    let current: UploadStatus
    try {
      current = (await command('status')) as UploadStatus
    } catch {
      throw error
    }
    if (current.phase === 'sending')
      publish(
        (
          (await command('patch_result', {
            status: null,
            error: String(error),
          })) as ReadResult
        ).status
      )
    else publish(await command('read_failed', { error: String(error) }))
    return status!
  }
}
