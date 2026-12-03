// Worker retry policy (BAD-681, FORK.md): the retry line of a worker's row on the worker island
// above the chat composer (BAD-1394; the crew view it first sat in is gone upstream). The worker
// that ended says whether Orca waits to restart it (and when), restarted it or gave up, with the
// try number and why it ended; the restarted worker says which retry it is.
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ForkCrewRetryState } from '../../../../shared/fork/worker-retry-crew'

function clock(iso: string | undefined): string {
  const at = iso ? new Date(iso) : null
  return at && Number.isFinite(at.getTime())
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '-'
}

export function forkWorkerRetryText(retry: ForkCrewRetryState, t: Translate = translate): string {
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

export type ForkWorkerDockRetryLine = {
  text: string
  state: ForkCrewRetryState['state']
  /** The worker that ended and Orca gave up on: drawn as a failure. */
  gaveUp: boolean
}

/** The row's retry line, or null for a worker with no retry (and every non-worker row). */
export function useForkWorkerDockRetry(
  row: { forkRetry?: ForkCrewRetryState } | undefined
): ForkWorkerDockRetryLine | null {
  const t = useTranslate()
  const retry = row?.forkRetry
  if (!retry) {
    return null
  }
  return {
    text: forkWorkerRetryText(retry, t),
    state: retry.state,
    gaveUp: retry.state === 'gave-up' && retry.side === 'ended'
  }
}
