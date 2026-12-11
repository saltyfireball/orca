// Restart guard hooks for ipc/app.ts (FORK.md "Restart guard"). That upstream file sits at
// max-lines, so its quit import comes through here with the guard, `app:relaunch` is registered
// here around upstream's own handler (BAD-1640), and `app:restart`'s body runs here (v1.4.302 merge).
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
      // As upstream (v1.4.305): register first, so a failure rejects before cleanup closes anything.
      relaunchApp('renderer-request')
      await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
      await announceRuntimeRelaunch()
      quitProcess()
    })
  )
}

/** `app:restart` from the main window: upstream's restart (a normal quit flushes daemon checkpoints
 *  and telemetry) through the restart guard. */
export function forkAdminRestart(
  onBeforeRelaunch: Parameters<typeof runBeforeRelaunchCleanup>[0]
): ReturnType<typeof guardForkRestart> {
  return guardForkRestart('restart', async () => {
    // As upstream (v1.4.305): register first, so a failure rejects before cleanup closes anything.
    relaunchApp('admin-restart')
    await runBeforeRelaunchCleanup(onBeforeRelaunch)
    await announceRuntimeRelaunch()
    setTimeout(quitProcess, 150)
  })
}
