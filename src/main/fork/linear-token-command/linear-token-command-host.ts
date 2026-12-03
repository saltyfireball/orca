// Linear from a token command (BAD-1387 follow-up, FORK.md "Linear on a host without Orca Cloud"):
// what the Settings card reads and writes on a host, this computer's or a paired server's.
import { getStatus } from '../../linear/accounts/linear-account-client'
import type { ForkLinearTokenCommandStatus } from '../../../shared/fork/linear-token-command-host'
import type { LinearConnectionStatus } from '../../../shared/linear/workspace-types'
import {
  FORK_LINEAR_TOKEN_COMMAND_KEY,
  forkLinearTokenCommand
} from '../../../shared/fork/linear-token-command'
import { LINEAR_TOKEN_COMMAND_WORKSPACE_ID } from './linear-token-command-source'

/** The saved command and how this host reaches Linear now. Runs the command when it has no key yet. */
export async function readLinearTokenCommandStatus(
  settings: Record<string, unknown>
): Promise<ForkLinearTokenCommandStatus> {
  const stored = settings[FORK_LINEAR_TOKEN_COMMAND_KEY]
  const command = typeof stored === 'string' ? stored : ''
  const status = await getStatus()
  const viewer = status.viewer
    ? {
        name: status.viewer.displayName,
        organization: status.viewer.organizationName
      }
    : undefined
  if (status.connected) {
    const viaCommand = (status.workspaces ?? []).some(
      (workspace) => workspace.id === LINEAR_TOKEN_COMMAND_WORKSPACE_ID
    )
    return {
      command,
      linear: viaCommand ? 'command' : 'saved',
      ...(viewer ? { viewer } : {})
    }
  }
  return {
    command,
    linear: forkLinearTokenCommand(settings) ? 'failing' : 'off'
  }
}

/** `orca bot connectors`' Linear detail when the command connects: who it connected as. */
export function linearTokenCommandConnectorDetail(
  status: Pick<LinearConnectionStatus, 'connected' | 'workspaces'>
): string | undefined {
  const workspace = status.connected
    ? status.workspaces?.find((entry) => entry.id === LINEAR_TOKEN_COMMAND_WORKSPACE_ID)
    : undefined
  return workspace
    ? `Connected via command as ${workspace.displayName} (${workspace.organizationName}).`
    : undefined
}
