// Worker archive (FORK.md, BAD-669): mounted once at the app root. Reads why each finished worker
// workspace is still there about every minute, and tells this machine which workspace the window
// shows so the archive never removes it from under you.
import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { readForkWorkerArchiveStatus, reportForkWorkspaceFocus } from './worker-archive-client'
import { setWorkerArchiveStatus } from './worker-archive-store'

const POLL_MS = 60_000
/** One id per window; the host drops it when the reports stop. */
const CLIENT_ID = `window-${Math.random().toString(36).slice(2)}`

/**
 * BAD-1199: reads the archive status now and every POLL_MS while the window shows (4x slower behind
 * another app, none while hidden or minimized): each read is a host query over every finished
 * dispatch. Returns the stop function.
 */
export function startWorkerArchiveStatusPoll(): () => void {
  const read = (): void => {
    void readForkWorkerArchiveStatus().then(setWorkerArchiveStatus, () => undefined)
  }
  return installWindowVisibilityInterval({
    run: read,
    intervalMs: POLL_MS,
    slowWhileUnfocused: true
  })
}

export function ForkWorkerArchiveReporter(): null {
  const active = useAppStoreKey('activeWorktreeId')
  useEffect(() => {
    const report = (): void => {
      void reportForkWorkspaceFocus(CLIENT_ID, active ?? null).catch(() => undefined)
    }
    report()
    const timer = setInterval(report, POLL_MS)
    return () => clearInterval(timer)
  }, [active])
  useEffect(() => startWorkerArchiveStatusPoll(), [])
  return null
}
