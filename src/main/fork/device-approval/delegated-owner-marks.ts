// Fork (BAD-1733, FORK.md "Owner's own devices"): a phone that reaches a paired server through the
// owner's desktop is a delegated row on that server, which the server's own window can mark (as it
// marks a phone paired straight to it). A headless server has no window, so the desktop that relays
// the phone tells the server which of its phones its owner marked as theirs in the desktop's own
// window: after each delegated device sync, and again when a mark changes there.
import {
  DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES,
  type DelegatedPhone
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import {
  FORK_DELEGATED_OWNER_MARKS_METHOD,
  FORK_DELEGATED_OWNER_MARKS_RUNTIME_CAPABILITY
} from '../../../shared/fork/delegated-owner-marks-capability'
import type { ForkDelegatedOwnerMarksParams } from '../../../shared/fork/device-approval'
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import type {
  MobileDesktopRelayHost,
  MobileDesktopRelayHosts
} from '../../runtime/mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  forkOwnerDeviceMark,
  forkOwnerMarkedDeviceIdsNow,
  onForkOwnerMarksChanged,
  setForkDelegatedOwnerMarks
} from './owner-device-marks'

/** Whether the desktop's account claim is known to be someone other than the host's owner: the
 *  host's Orca Cloud account, or on a host with none the accounts its marked devices claim. */
function anotherPersons(context: RpcContext, claimId: string | null): boolean {
  if (!claimId) {
    return false
  }
  const hostAccount = context.runtime.parts.bots.getConnectorCloud?.()?.signedInAccount() ?? null
  if (hostAccount) {
    return claimId !== hostAccount
  }
  const owners = forkOwnerMarkedDeviceIdsNow().flatMap(
    (id) => context.runtime.parts.host.pairedDeviceAccount?.(id)?.id ?? []
  )
  return owners.length > 0 && !owners.includes(claimId)
}

/** The host's side: only a computer paired straight here, as its own runtime (not an agent's CLI
 *  over its pairing), and not a teammate's, names its relayed phones' marks. */
export async function forkTakeDelegatedOwnerMarks(
  params: ForkDelegatedOwnerMarksParams,
  context: RpcContext
): Promise<{ marked: number }> {
  const { caller } = context
  if (
    caller?.kind !== 'paired-device' ||
    isAgentRpcCaller(caller) ||
    !context.delegatedMobileDevices
  ) {
    throw new Error(
      "Only a computer paired to this host names which of the phones it relays here are its owner's."
    )
  }
  if (anotherPersons(context, context.deviceSelf?.orcaAccount()?.id ?? null)) {
    throw new Error("This computer is signed in to another account than this host's owner.")
  }
  return setForkDelegatedOwnerMarks(caller.deviceId, params.phoneKeys, params.clientInstanceId)
}

const senders = new Map<string, () => Promise<void>>()
let stopWatch: (() => void) | null = null

function resendAll(): void {
  for (const send of senders.values()) {
    void send().catch(logSendError)
  }
}

const logSendError = (error: unknown): void => {
  console.warn('[owner-devices] Could not tell a server which relayed phones are yours:', error)
}

/** The desktop's side, after a delegated device sync to `host` answered: the phones among `phones`
 *  marked as the owner's here, to a server that takes them. Never fails the sync. */
export function forkSendDelegatedOwnerMarks(
  hosts: Pick<MobileDesktopRelayHosts, 'call'>,
  host: MobileDesktopRelayHost,
  capabilities: readonly string[],
  phones: readonly DelegatedPhone[],
  clientInstanceId: string | undefined
): void {
  if (!capabilities.includes(FORK_DELEGATED_OWNER_MARKS_RUNTIME_CAPABILITY)) {
    senders.delete(host.environmentId)
    return
  }
  const send = async (): Promise<void> => {
    const phoneKeys = phones
      .slice(0, DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES)
      .filter((phone) => phone.scope === undefined && forkOwnerDeviceMark(phone.phoneKey) !== null)
      .map((phone) => phone.phoneKey)
    const response = await hosts.call(host, FORK_DELEGATED_OWNER_MARKS_METHOD, {
      phoneKeys,
      ...(clientInstanceId ? { clientInstanceId } : {})
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
  }
  senders.set(host.environmentId, send)
  stopWatch ??= onForkOwnerMarksChanged(resendAll)
  void send().catch(logSendError)
}

export function resetForkDelegatedOwnerMarksForTests(): void {
  senders.clear()
  stopWatch?.()
  stopWatch = null
}
