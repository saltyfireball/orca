// Fork (BAD-1759): an agent's create runs no repository program; older hosts strip the marker.
import { pairingAgentMarker } from '../../shared/fork/pairing-person'
import { cliCaller } from '../automations/automation-caller-chat'

/** Upstream's caller of a create, with the agent the CLI runs under. */
export function forkCliCaller(callerTerminalHandle: string | undefined, isRemote: boolean) {
  const callerAgentMarker = pairingAgentMarker(process.env)
  return {
    ...cliCaller(callerTerminalHandle, isRemote),
    ...(callerAgentMarker ? { callerAgentMarker } : {})
  }
}
