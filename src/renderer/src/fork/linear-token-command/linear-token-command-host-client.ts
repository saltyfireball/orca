// Linear from a token command (BAD-1387 follow-up): the card's calls to a host. Every host answers
// for itself; this computer's value is written through the window's own settings, a server's
// through fork.linearTokenCommand.set there, which takes writes only from a paired window.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  FORK_LINEAR_TOKEN_COMMAND_SET_METHOD,
  FORK_LINEAR_TOKEN_COMMAND_STATUS_METHOD,
  type ForkLinearTokenCommandStatus
} from '../../../../shared/fork/linear-token-command-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// Reading the status may run the command (20 seconds at most) and then ask Linear.
const HOST_CALL_TIMEOUT_MS = 45_000

export type HostLinearTokenCommand =
  | { state: 'loading' }
  /** An older host without these methods. */
  | { state: 'unsupported' }
  | { state: 'error'; message: string }
  | { state: 'ready'; status: ForkLinearTokenCommandStatus }

export function hostKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? `environment:${target.environmentId}` : 'local'
}

function settled(error: unknown): HostLinearTokenCommand {
  return hasRuntimeRpcErrorCode(error, 'method_not_found')
    ? { state: 'unsupported' }
    : { state: 'error', message: errorMessage(error) }
}

export async function readHostLinearTokenCommand(
  target: RuntimeClientTarget
): Promise<HostLinearTokenCommand> {
  try {
    const status = await callRuntimeRpc<ForkLinearTokenCommandStatus>(
      target,
      FORK_LINEAR_TOKEN_COMMAND_STATUS_METHOD,
      undefined,
      { timeoutMs: HOST_CALL_TIMEOUT_MS }
    )
    return { state: 'ready', status }
  } catch (error) {
    return settled(error)
  }
}

/** Sets the command on a paired server; empty turns it off. Answers with the server's new status. */
export async function setServerLinearTokenCommand(
  environmentId: string,
  command: string
): Promise<HostLinearTokenCommand> {
  try {
    const status = await callRuntimeRpc<ForkLinearTokenCommandStatus>(
      { kind: 'environment', environmentId },
      FORK_LINEAR_TOKEN_COMMAND_SET_METHOD,
      { command: command.trim() },
      { timeoutMs: HOST_CALL_TIMEOUT_MS }
    )
    return { state: 'ready', status }
  } catch (error) {
    return settled(error)
  }
}
