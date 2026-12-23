import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { loadForkRebootHolds } from '../../fork/pause-all/pause-all-reboot-holds'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readSystemBootId } from '../../system/system-boot'

/** Capture before desktop's dead-terminal sweep retires the rows. Never block startup on launches. */
export async function scheduleRebootRecovery(
  runtime: OrcaRuntimeService | null,
  store: Store,
  server: AgentHookServer,
  provider: { probePtyLiveness(ptyId: string): Promise<boolean | null> } | null | undefined
): Promise<void> {
  if (!runtime || !provider) {
    return
  }
  try {
    const boot = await readSystemBootId()
    if (!boot) {
      return
    }
    // Fork (BAD-2080): the turns an earlier start held come first; a newer cut of a pane replaces its.
    const held = await loadForkRebootHolds(
      server.listUnconfirmedRestoredStatuses(),
      store.getSettings().nativeChatResumeWorkOnRestart === true
    )
    const fresh = server.takeRebootedTurns(boot)
    const cutAgain = new Set(fresh.map((row) => row.paneKey))
    const turns = [...held.filter((row) => !cutAgain.has(row.paneKey)), ...fresh]
    if (turns.length && store.getSettings().nativeChatResumeWorkOnRestart) {
      const probe = (id: string) => provider.probePtyLiveness(id)
      void import('../../runtime/terminal/recovery/rebooted-terminal-turns')
        .then(({ recoverRebootedTerminalTurns }) =>
          recoverRebootedTerminalTurns({ runtime, store, probe }, turns)
        )
        .catch((error) => console.warn('[terminal] reboot recovery failed', error))
    }
  } catch (error) {
    console.warn('[terminal] reboot detection failed', error)
  }
}
