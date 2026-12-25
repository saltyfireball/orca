import { waitForTerminalOutputParsed } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { executeTerminalStartupCommandPaste } from '../../input/paste/terminal-startup-command-paste'
import { resolveTerminalPasteRuntime } from '../../input/paste/terminal-paste-runtime'
import type { DeferredColdRestoreSession } from '../deferred-cold-restore-and-snapshot-session'

// Fork BAD-925: live output (the echo of the paste itself) re-arms the delivery timer while a paste is
// still in flight; each startup is typed once, however often the timer fires.
const startedStartups = new WeakSet<object>()

export function bindStartupCommandDelivery(session: DeferredColdRestoreSession): void {
  const isStartupPasteTargetCurrent = (ptyId: string | null): boolean =>
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    session.transport.getPtyId() === ptyId
  const runTerminalPasteStartupCommand = async (
    command: string,
    current: () => boolean
  ): Promise<boolean> => {
    const ptyId = session.transport.getPtyId()
    const result = await executeTerminalStartupCommandPaste({
      command,
      pane: session.pane,
      ptyId,
      runtime: resolveTerminalPasteRuntime({
        platform: CLIENT_PLATFORM,
        ptyId,
        transport: session.transport,
        isWindowsConpty: session.isNativeWindowsConpty
      }),
      transport: session.transport,
      isTargetCurrent: (target) => current() && isStartupPasteTargetCurrent(target)
    })
    if (result.status !== 'pasted' || !current() || !isStartupPasteTargetCurrent(ptyId)) {
      return false
    }
    // Fork BAD-747: a typed-only command waits for the person's Enter.
    return session.pendingStartupCommand?.typeOnly === true
      ? true
      : session.transport.sendInput('\r', 'launch')
  }
  session.schedulePendingStartupCommandDelivery = (): void => {
    const startup = session.pendingStartupCommand
    if (!startup || startup.resumeSource?.cancelled || startedStartups.has(startup)) {
      return
    }
    if (session.startupInjectTimer !== null) {
      clearTimeout(session.startupInjectTimer)
    }
    const generation = session.transportStreamGeneration
    const isCurrent = (): boolean =>
      !session.disposed &&
      session.pendingStartupCommand === startup &&
      !startup.resumeSource?.cancelled &&
      generation === session.transportStreamGeneration &&
      (startup.isCurrent?.() ?? true)
    session.startupInjectTimer = setTimeout(() => {
      session.startupInjectTimer = null
      void (async () => {
        if (!isCurrent() || startedStartups.has(startup)) {
          return
        }
        startedStartups.add(startup)
        if (session.shouldDeliverStartupViaTerminalPaste) {
          await waitForTerminalOutputParsed(session.pane.terminal)
        }
        if (!isCurrent()) {
          // Nothing was typed: a later schedule may still deliver it.
          startedStartups.delete(startup)
          return
        }
        const command = startup.command
        const submitted = session.shouldDeliverStartupViaTerminalPaste
          ? await runTerminalPasteStartupCommand(command, isCurrent)
          : session.transport.sendInput(`${command}\r`, 'launch')
        if (submitted) {
          session.armStartupDraftReadinessObservation()
        } else {
          session.releaseUnattemptedStartupDraftPasteDelivery()
        }
        if (session.pendingStartupCommand === startup) {
          session.pendingStartupCommand = null
        }
      })()
    }, 50)
  }
}
