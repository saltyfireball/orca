// Fork hook for websocket-requests.ts (FORK.md "Device approval", SLRM-2271): the check and its reply.
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import { forkDeviceApprovalRefusal } from './device-approval-service'

/** A device waiting for approval gets no access: replies with the refusal and returns true. */
export function forkRefusedUnapprovedDevice(
  runtime: { parts: { host: { getRuntimeId(): string } } },
  device: DeviceEntry,
  request: { id: string; method: string },
  reply: (message: string) => void
): boolean {
  const refusal = forkDeviceApprovalRefusal(
    runtime,
    device,
    request,
    runtime.parts.host.getRuntimeId()
  )
  if (refusal) {
    reply(refusal)
  }
  return refusal !== null
}
