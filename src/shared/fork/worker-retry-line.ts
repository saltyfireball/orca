// Worker retry policy (BAD-681, FORK.md): the retry line of a worker's row, in the words both the
// desktop's worker island (BAD-1394) and the phone's worker sheet (BAD-1444) show. The worker that
// ended says whether Orca waits to restart it (and when), restarted it or gave up, with the try
// number and why it ended; the restarted worker says which retry it is.
import type { ForkCrewRetryState } from './worker-retry-crew'

/** The desktop's and the phone's translate: a key, its English fallback and interpolation values. */
export type WorkerRetryTranslate = (
  key: string,
  fallback: string,
  options?: { count?: number; time?: string; reason?: string; detail?: string }
) => string

/** HH:MM of a waiting restart in the device's locale, or '-' when the host sent none. */
function clock(iso: string | undefined): string {
  const at = iso ? new Date(iso) : null
  return at && Number.isFinite(at.getTime())
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '-'
}

export function forkWorkerRetryText(retry: ForkCrewRetryState, t: WorkerRetryTranslate): string {
  const n = { count: retry.attempt }
  if (retry.side === 'restart') {
    return t('fork.workerRetry.dock.isRetry', 'Retry {{count}}, started after: {{reason}}', {
      ...n,
      reason: retry.reason
    })
  }
  switch (retry.state) {
    case 'waiting':
      return t(
        'fork.workerRetry.dock.waiting',
        'Retry {{count}} waits until {{time}}: {{reason}}',
        { ...n, time: clock(retry.dueAt), reason: retry.reason }
      )
    case 'restarted':
      return t('fork.workerRetry.dock.restarted', 'Restarted as retry {{count}}: {{reason}}', {
        ...n,
        reason: retry.reason
      })
    case 'gave-up':
      return t(
        'fork.workerRetry.dock.gaveUp',
        'Gave up at retry {{count}} ({{detail}}): {{reason}}',
        { ...n, detail: retry.detail ?? '-', reason: retry.reason }
      )
  }
}

/** The worker that ended and Orca gave up on: both rows draw it as a failure. */
export function forkWorkerRetryGaveUp(retry: ForkCrewRetryState): boolean {
  return retry.state === 'gave-up' && retry.side === 'ended'
}
