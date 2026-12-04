// Worker retry policy (BAD-681, FORK.md): the retry line of a worker's row on the worker island
// above the chat composer (BAD-1394; the crew view it first sat in is gone upstream). Its words come
// from the formatter the phone's worker sheet shares (BAD-1444).
import { useTranslate } from '@/i18n/use-translate'
import type { ForkCrewRetryState } from '../../../../shared/fork/worker-retry-crew'
import {
  forkWorkerRetryGaveUp,
  forkWorkerRetryText
} from '../../../../shared/fork/worker-retry-line'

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
    gaveUp: forkWorkerRetryGaveUp(retry)
  }
}
