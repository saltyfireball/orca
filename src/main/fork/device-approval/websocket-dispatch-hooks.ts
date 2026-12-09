// Fork hook for runtime-rpc-websocket-dispatch.ts (FORK.md "Device approval", SLRM-2271). That
// upstream file sits at max-lines, so its worktree-remove schema import comes through here with the
// fork's check, and the refusal is sent here: one `if` there (BAD-1640).
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import { forkDeviceApprovalRefusal } from './device-approval-service'

export { WorktreeRemove } from '../../../shared/rpc-contract/workspaces/worktree-params'

/** A device waiting for approval gets no access: replies with the refusal and returns true. */
export function forkRefusedUnapprovedDevice(
  server: WeakKey,
  device: DeviceEntry,
  request: { id: string; method: string },
  runtime: { getRuntimeId(): string },
  reply: (message: string) => void
): boolean {
  const refusal = forkDeviceApprovalRefusal(server, device, request, runtime.getRuntimeId())
  if (refusal) {
    reply(refusal)
  }
  return refusal !== null
}
