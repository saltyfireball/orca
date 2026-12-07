// BAD-1475 (FORK.md "Owner-only actions need a person"): `orca agent hooks on|off` switches the
// managed agent hooks, and new terminals get the command guards from the hook server, so an agent
// must not switch them for itself. A running app writes the switch through fork.settings.update
// with the caller's report (an agent's write waits for a person's yes, refused with no window); with
// no app to ask, an agent's shell is refused before the CLI writes the settings file itself.
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { pairingCallerReport } from '../../shared/fork/pairing-person'
import type { ForkSettingsUpdateResult } from '../../shared/fork/settings-wire'

/** Writes agentStatusHooksEnabled in the running app as `orca settings set` does. */
export async function forkSetAgentHooksInRuntime(
  client: RuntimeClient,
  enabled: boolean
): Promise<void> {
  const reply = await client.call<ForkSettingsUpdateResult>('fork.settings.update', {
    set: { agentStatusHooksEnabled: enabled },
    ...pairingCallerReport(process.env)
  })
  const [rejected] = reply.result.rejected
  if (rejected) {
    throw new RuntimeClientError('invalid_argument', `${rejected.key}: ${rejected.reason}`)
  }
}

/** Throws when an agent's shell would write the hook switch to disk with no app to ask a person. */
export function forkRefuseOfflineAgentHooks(
  env: Readonly<Record<string, string | undefined>>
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
      `Refused: switching the agent hooks needs a person, and ${asker} asked. No Orca app answers here to ask in. Ask the user to run the command in their own terminal.`
    )
  }
}
