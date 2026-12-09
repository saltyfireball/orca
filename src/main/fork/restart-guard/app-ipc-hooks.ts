// Restart guard hooks for ipc/app.ts (FORK.md "Restart guard"). That upstream file sits at
// max-lines, so its quit import comes through here with the guard, and `app:relaunch` is registered
// here around upstream's own handler (BAD-1640).
import { ipcMain } from 'electron'
import {
  announceRuntimeRelaunch,
  relaunchApp,
  runBeforeRelaunchCleanup
} from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { guardForkRestart } from './restart-guard-hooks'

export { guardForkRestart, quitProcess }

/** `app:relaunch` through the restart guard; a restart run after the guard's wait takes the normal
 *  quit, so will-quit flushes. */
export function forkHandleRelaunch(
  channel: string,
  options: { onBeforeRelaunch?: Parameters<typeof runBeforeRelaunchCleanup>[0] },
  relaunch: () => Promise<void>
): void {
  ipcMain.handle(channel, () =>
    guardForkRestart('restart', relaunch, async () => {
      await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
      await announceRuntimeRelaunch()
      relaunchApp('renderer-request')
      quitProcess()
    })
  )
}
