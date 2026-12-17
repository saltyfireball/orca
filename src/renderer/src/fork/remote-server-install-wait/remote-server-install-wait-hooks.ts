// Fork (BAD-1246): a server that holds an install until its busy agents finish keeps its row on that
// wait, and the desktop follows it there. Hooks for remote-server-update-runs.ts (split out of
// remote-server-updates.ts upstream in v1.4.313): each is one call there.
import type { AppState } from '../../store/types'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTransport
} from '../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { followRemoteServerInstallWait } from '../../../../shared/remote-runtime/host-updates/remote-server-install-wait-follow'

type Get = () => AppState
type Set = (updates: Pick<AppState, 'remoteServerUpdates'>) => void

/** The store's `set` for a check's results: a row that holds an install is left to its follow. */
export function forkSetUnlessInstallHeld(get: Get, set: Set): Set {
  return (updates) => {
    for (const [id, entry] of get().remoteServerUpdates) {
      if (entry.installWaiting && updates.remoteServerUpdates.get(id) !== entry) {
        return
      }
    }
    set(updates)
  }
}

/** After an install returns: when the server holds it, follow the row until it runs or stops. Not
 *  awaited, so a long wait never blocks checking or updating other servers. The follow owns the
 *  row while it is held, whatever object a check copied it into. */
export function forkFollowHeldInstall(
  done: RemoteServerUpdateEntry,
  get: Get,
  set: Set,
  transport: RemoteServerUpdateTransport
): void {
  if (!done.installWaiting) {
    return
  }
  const id = done.environmentId
  void followRemoteServerInstallWait(
    done,
    transport,
    (progress) =>
      set({ remoteServerUpdates: new Map(get().remoteServerUpdates).set(id, progress) }),
    { stopped: () => !get().remoteServerUpdates.get(id)?.installWaiting }
  )
}
