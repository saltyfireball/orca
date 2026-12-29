/** Transport-proven identity, never request params, controls durable ledger namespaces and whose view a launch moves. */

import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/cli-agent-caller-capability'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'

export type RpcCallerIdentity =
  /** The `orca` CLI over the runtime socket, and the in-process bridges that relay it. */
  | { kind: 'local-cli' }
  /** All local IPC windows share identity across reload and app restart. */
  | { kind: 'desktop' }
  /** A paired phone or remote desktop, by its device subject, which survives credential rotation.
   *  `agent`: not a person's window: the orca CLI calling with that device's pairing
   *  (`--environment`), or any client that does not prove it is a phone or a person's window. */
  | { kind: 'paired-device'; deviceId: string; agent?: true }

export const DESKTOP_RPC_CALLER: RpcCallerIdentity = { kind: 'desktop' }
/** Stamped by the owner-token runtime socket, which only the local `orca` CLI holds. */
export const LOCAL_CLI_RPC_CALLER: RpcCallerIdentity = { kind: 'local-cli' }

/** The orca CLI agents run, on this host or over a device's pairing; people's windows and phones are not. */
export function isAgentRpcCaller(caller: RpcCallerIdentity | undefined): boolean {
  return caller?.kind === 'local-cli' || (caller?.kind === 'paired-device' && caller.agent === true)
}

/** A person's window, phone or paired desktop, as opposed to the CLI and plugins. */
export function isPersonRpcCaller(context: {
  caller?: RpcCallerIdentity
  plugin?: unknown
}): boolean {
  return (
    context.caller !== undefined &&
    !isAgentRpcCaller(context.caller) &&
    context.plugin === undefined
  )
}

export function projectRemovalRpcCaller(context: {
  caller?: RpcCallerIdentity
  plugin?: unknown
}): 'window' | 'cli' | 'rpc' {
  if (context.plugin !== undefined) {
    return 'rpc'
  }
  if (isAgentRpcCaller(context.caller)) {
    return 'cli'
  }
  return context.caller?.kind === 'desktop' ? 'window' : 'rpc'
}

/** Trust explicit transport identity; unnamed declared clients have none. Temporarily, no declared client means local CLI.
 * The runtime socket stamps local-cli explicitly; plugin approval never trusts identity alone (it needs the approve fingerprint). */
export function resolveRpcCallerIdentity(
  transport:
    | {
        caller?: RpcCallerIdentity
        clientKind?: 'mobile' | 'runtime'
        pairedDeviceId?: string
        clientCapabilities?: readonly string[]
      }
    | undefined
): RpcCallerIdentity | undefined {
  if (transport?.caller) {
    return transport.caller
  }
  const deviceId = transport?.pairedDeviceId?.trim()
  if (deviceId) {
    return isPairedPersonWindow(transport)
      ? { kind: 'paired-device', deviceId }
      : { kind: 'paired-device', deviceId, agent: true }
  }
  return transport?.clientKind === undefined ? { kind: 'local-cli' } : undefined
}

/** Fork (BAD-1781): a paired caller is a person only when it shows it is one: a phone (the host's
 *  own device row says mobile, `clientKind`) or a paired window that declares the person-approvals
 *  claim (the desktop app and the browser client send it; the orca CLI never does). The orca CLI's
 *  claim wins over both. Leaving every claim out gains nothing: an unknown client is an agent. */
function isPairedPersonWindow(
  transport:
    | { clientKind?: 'mobile' | 'runtime'; clientCapabilities?: readonly string[] }
    | undefined
): boolean {
  const capabilities = transport?.clientCapabilities ?? []
  if (capabilities.includes(CLI_AGENT_CALLER_CLIENT_CAPABILITY)) {
    return false
  }
  return (
    transport?.clientKind === 'mobile' ||
    capabilities.includes(ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY)
  )
}

/** Permanent durable-ledger keys: existing CLI and device rows must remain addressable across versions. */
export function rpcCallerOperationKey(caller: RpcCallerIdentity): string {
  switch (caller.kind) {
    case 'local-cli':
      return 'trusted-local:runtime'
    case 'desktop':
      return 'trusted-local:desktop'
    case 'paired-device':
      return caller.deviceId
  }
}
