// Fork (BAD-1335): the computer accepted Restart Orca but holds it until its busy agents finish.
// The phone reads its status until it restarts (the sheet then goes on as for a restart asked for
// now) or the wait is stopped there (the update is offered again), so the note counts down and
// clears; and the sheet's Restart Now and Stop Waiting end the wait from the phone.
import { followRemoteServerInstallWait } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-install-wait-follow'
import type { RemoteServerUpdateEntry } from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import type { HostClientAcquisition } from '../../../transport/connection/host-client-acquisition-registry'
import type { RpcClientContextValue } from '../../../transport/connection/rpc-client-context-contract'
import { PHONE_UPDATE_TIMING } from './host-orca-update-entry'
import { updaterInstallWaitResolve } from './host-orca-update-operations'
import { connectedClient, hostOrcaUpdateTarget, stageTransport } from './host-orca-update-transport'

// One follower per computer; a second Restart tap joins the host's wait and this one keeps reading.
const following = new Set<string>()

/** Restart Orca's result as the sheet goes on with it: a restart the computer holds is followed
 *  until it runs or the wait is stopped (the entry it ended on); any other result as it came.
 *  `read` is the store's update for the computer; with no entry left it was removed or closed.
 *  (host-orca-update.ts sits at max-lines, so the follow is one call there.) */
export async function followHeld(
  connections: RpcClientContextValue,
  hostId: string,
  staged: RemoteServerUpdateEntry | null,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  read: (hostId: string) => { entry: RemoteServerUpdateEntry | null }
): Promise<RemoteServerUpdateEntry | null> {
  if (!staged?.installWaiting) {
    return staged
  }
  const done = await followHostOrcaInstallWait(connections, hostId, staged, {
    alive: () => read(hostId).entry !== null,
    shown: () => read(hostId).entry?.installWaiting !== undefined,
    onProgress
  })
  return done ?? staged
}

/** The entry the wait ended on, or null when another follower has it or the computer was removed. */
async function followHostOrcaInstallWait(
  connections: RpcClientContextValue,
  hostId: string,
  entry: RemoteServerUpdateEntry,
  follow: {
    alive: () => boolean
    /** False once the store no longer shows this wait. */
    shown: () => boolean
    onProgress: (entry: RemoteServerUpdateEntry) => void
  }
): Promise<RemoteServerUpdateEntry | null> {
  if (following.has(hostId)) {
    return null
  }
  following.add(hostId)
  const holder: HostClientAcquisition = {}
  // A server's calls ride the computer's connection, so that is the one held open.
  const connectionHostId = hostOrcaUpdateTarget(hostId).hostId
  connections.acquire(connectionHostId, holder)
  try {
    return await followRemoteServerInstallWait(
      entry,
      stageTransport(connections, hostId, follow.alive),
      follow.onProgress,
      { timing: PHONE_UPDATE_TIMING, stopped: () => !follow.alive() || !follow.shown() }
    )
  } catch {
    // A removed computer ends the follow; nothing is left to show.
    return null
  } finally {
    following.delete(hostId)
    connections.release(connectionHostId, holder)
  }
}

/** The sheet's Restart Now or Stop Waiting; the follower shows what happens next. */
export async function resolveHostOrcaInstallWait(
  connections: RpcClientContextValue,
  hostId: string,
  choice: 'now' | 'stop'
): Promise<void> {
  try {
    await updaterInstallWaitResolve.request(connectedClient(connections, hostId), { choice })
  } catch {
    // An older host or a dropped call: the note stays and the restart still comes by itself.
  }
}
