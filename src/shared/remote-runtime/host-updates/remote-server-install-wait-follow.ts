// Fork (BAD-1246): a host that holds an accepted update install for busy agents restarts by itself
// once they finish, or not at all if someone stops the wait there. The client reads the host's
// updater status until one happens, so its row says what the host waits on and clears after.
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdateTiming
} from './remote-server-update-entry'
import {
  installRemoteServerUpdate,
  type RemoteServerUpdateStageTransport
} from './remote-server-update-stages'

/** A wait lasts as long as an agent's turn; a slow read is enough to keep the row current. */
export const REMOTE_SERVER_INSTALL_WAIT_POLL_MS = 3000
const STATUS_TIMEOUT_MS = 10_000

export async function followRemoteServerInstallWait(
  entry: RemoteServerUpdateEntry,
  transport: RemoteServerUpdateStageTransport,
  onProgress: (entry: RemoteServerUpdateEntry) => void,
  options: {
    pollIntervalMs?: number
    timing?: RemoteServerUpdateTiming
    /** True once the caller no longer shows this entry (removed server, a new run). */
    stopped?: () => boolean
  } = {}
): Promise<RemoteServerUpdateEntry> {
  const pollIntervalMs = options.pollIntervalMs ?? REMOTE_SERVER_INSTALL_WAIT_POLL_MS
  let next = entry
  while (next.installWaiting && !options.stopped?.()) {
    await transport.wait(pollIntervalMs)
    if (options.stopped?.()) {
      break
    }
    let snapshot
    try {
      snapshot = await transport.getUpdaterStatus(entry.environmentId, STATUS_TIMEOUT_MS)
    } catch {
      // Unreachable mid-wait or mid-restart; the next read tells which.
      continue
    }
    const sameProcess = snapshot.runtimeId === entry.runtimeId
    if (sameProcess && !snapshot.installing) {
      if (snapshot.installWaiting) {
        if (JSON.stringify(snapshot.installWaiting) !== JSON.stringify(next.installWaiting)) {
          next = { ...next, installWaiting: snapshot.installWaiting }
          onProgress(next)
        }
        continue
      }
      if (snapshot.installWaiting === null) {
        // Stopped on the host: the update is still downloaded there and can be asked for again.
        const { installWaiting: _stopped, ...rest } = next
        next = { ...rest, phase: 'available' }
        onProgress(next)
        return next
      }
      // A host that does not report its wait: only its restart ends this.
      continue
    }
    // The install went ahead: wait for the replacement process as a restart asked for now does.
    return installRemoteServerUpdate(next, transport, onProgress, {
      ...(options.timing ? { timing: options.timing } : {}),
      install: {
        accepted: true,
        fromVersion: next.currentVersion ?? '',
        targetVersion: next.targetVersion ?? '',
        runtimeId: entry.runtimeId ?? ''
      }
    })
  }
  return next
}
