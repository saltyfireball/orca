// BAD-1475 (FORK.md "Owner-only actions need a person"): `orca agent hooks on|off` switches the
// managed agent hooks, and new terminals get the command guards from the hook server, so an agent
// must not switch them for itself. A running app writes the switch through fork.settings.update
// with the caller's report (an agent's write waits for a person's yes, refused with no window); with
// no app to ask, an agent's shell is refused before the CLI writes the settings file itself.
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { pairingCallerReport } from '../../shared/fork/pairing-person'
import { forkWriteOwnerSettings } from './owner-settings-write'

/** Writes agentStatusHooksEnabled in the running app as `orca settings set` does. */
export async function forkSetAgentHooksInRuntime(
  client: RuntimeClient,
  enabled: boolean
): Promise<void> {
  await forkWriteOwnerSettings(
    client,
    { agentStatusHooksEnabled: enabled },
    pairingCallerReport(process.env)
  )
}

/** Throws when an agent's shell would write the hook switch to disk with no app to ask a person. */
export function forkRefuseOfflineAgentHooks(
  env: Readonly<Record<string, string | undefined>>
): void {
  forkRefuseOfflineAgent(env, 'switching the agent hooks')
}

/** Throws when an agent's shell asks for what only a person may do, with no app to ask one in. */
export function forkRefuseOfflineAgent(
  env: Readonly<Record<string, string | undefined>>,
  what: string
): void {
  const report = pairingCallerReport(env)
  const asker = report.callerAgentMarker
    ? `an agent (its shell has ${report.callerAgentMarker} set)`
    : report.callerTerminalHandle
      ? `a command in Orca terminal ${report.callerTerminalHandle}`
      : null
  if (asker) {
    throw new RuntimeClientError(
      'runtime_error',
      `Refused: ${what} needs a person, and ${asker} asked. No Orca app answers here to ask in. Ask the user to run the command in their own terminal.`
    )
  }
}
