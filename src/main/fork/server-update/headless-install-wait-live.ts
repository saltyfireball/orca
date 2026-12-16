// BAD-1876: installs the headless install wait as orcad's restart guard hooks, so upstream's
// supervised server updater (orcad-remote-updater.ts) waits for chats mid-turn through the same
// guardForkRemoteInstall the desktop's updater calls. The other hooks pass through: orcad has no
// menu, no window restart and no automatic install. Keep electron out of this file.
import {
  FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES,
  forkServerUpdateInstallCapMinutes,
  pickForkServerUpdateSettings
} from '../../../shared/fork/server-update'
import { setForkRestartGuardHooks } from '../restart-guard/restart-guard-hooks'
import { createHeadlessInstallWait } from './headless-install-wait'
import { forkChatInToolCall, listForkInstallTurns } from './server-update-live'

/** From installForkHeadlessHost; returns what stops it at shutdown. */
export function installForkHeadlessInstallWait(readSettings: () => unknown): () => void {
  const wait = createHeadlessInstallWait({
    turns: listForkInstallTurns,
    inToolCall: forkChatInToolCall,
    capMinutes: () =>
      forkServerUpdateInstallCapMinutes(pickForkServerUpdateSettings(readSettings())),
    waitMinutes: () => FORK_SERVER_UPDATE_DEFAULT_TURN_WAIT_MINUTES,
    now: Date.now
  })
  setForkRestartGuardHooks({
    menuItems: () => [],
    guardRestart: async (_kind, proceed) => proceed(),
    guardUpdateInstall: async (install) => install(),
    guardAutomaticInstall: (install) => install(),
    guardRemoteInstall: wait.guardRemoteInstall,
    remoteInstallWaiting: wait.remoteInstallWaiting,
    resolveRemoteInstallWait: wait.resolveRemoteInstallWait,
    onUpdaterStatus: () => {}
  })
  return wait.stop
}
