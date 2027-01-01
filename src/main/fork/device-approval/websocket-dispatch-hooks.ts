// Fork hook for websocket-requests.ts (FORK.md "Device approval", SLRM-2271): the check and its reply.
import type { DeviceEntry } from '../../runtime/rpc/server/pairing/device-entry'
import { forkDeviceApprovalRefusal } from './device-approval-service'
import { FORK_SERVER_CLIENT_CAPABILITY } from '#shared/fork/unused-device-access'

/** A device waiting for approval gets no access: replies with the refusal and returns true. */
export function forkRefusedUnapprovedDevice(
  runtime: { parts: { host: { getRuntimeId(): string } } },
  device: DeviceEntry,
  request: { id: string; method: string },
  reply: (message: string) => void,
  clientCapabilities?: readonly string[]
): boolean {
  const refusal = forkDeviceApprovalRefusal(
    runtime,
    device,
    request,
    runtime.parts.host.getRuntimeId(),
    clientCapabilities?.includes(FORK_SERVER_CLIENT_CAPABILITY)
  )
  if (refusal) {
    reply(refusal)
  }
  return refusal !== null
}
