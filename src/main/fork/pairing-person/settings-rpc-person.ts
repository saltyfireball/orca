// BAD-1449 (FORK.md "Owner-only actions"): upstream's settings RPCs write some owner-only keys too
// (agentDefaultArgs, agentDefaultEnv, agentCmdOverrides, terminalQuickCommands). The orca CLI never
// sends them there (its writes go through fork.settings.update), so the orca CLI's transport
// writing one is an agent speaking the RPC by hand: it waits for a person, as `orca settings` does.
import { InvalidArgumentError, type RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import {
  forkSettingIsAgentLimit,
  forkSettingNeedsPerson
} from '../../../shared/fork/settings-catalog/settings-access'
import {
  agentLaunchSettingsMutationUpdates,
  type AgentLaunchSettingsMutation
} from '../../../shared/agent-launch/choices/agent-launch-settings'
import { forkRequirePairingPerson } from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

/** Returns at once for a person or when no owner-only key is written; otherwise after a person's yes. */
export async function forkSettingsRpcPerson(
  ctx: GateContext,
  keys: Iterable<string>
): Promise<void> {
  if (!isAgentRpcCaller(ctx.caller)) {
    return
  }
  const unique = [...new Set(keys)]
  // BAD-1475: a cap or gate on agents that `orca settings` refuses to everyone is refused to the
  // orca CLI here too, whether or not upstream refuses it on its own.
  const limits = unique.filter(forkSettingIsAgentLimit)
  if (limits.length > 0) {
    throw new InvalidArgumentError(
      `Refused: ${limits.join(', ')} limit what agents may do, and the orca CLI may not change them. Change them in the Settings screen.`
    )
  }
  const listed = unique.filter(forkSettingNeedsPerson)
  if (listed.length === 0) {
    return
  }
  const transportAgent =
    ctx.caller?.kind === 'paired-device'
      ? 'the orca CLI on a paired computer, calling the settings RPC directly'
      : 'the orca CLI on this host, calling the settings RPC directly'
  await forkRequirePairingPerson(
    ctx,
    'guard-setting',
    { transportAgent },
    `Settings: ${listed.join(', ')}.`
  )
}

/** The keys a settings.update writes. */
export function forkSettingsUpdateKeys(params: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
}

/** The keys a settings.mutateAgentLaunch would change, read the way the host applies it. */
export function forkAgentLaunchMutationKeys(
  ctx: Pick<RpcContext, 'runtime'>,
  mutation: AgentLaunchSettingsMutation
): string[] {
  let before: Record<string, unknown>
  let updates: Record<string, unknown>
  try {
    const settings = ctx.runtime.parts.host.requireStore().getSettings()
    before = settings as Record<string, unknown>
    updates = agentLaunchSettingsMutationUpdates(settings, mutation, process.platform)
  } catch {
    // The host's own write fails the same way, before anything is saved.
    return []
  }
  return Object.keys(updates).filter(
    (key) => JSON.stringify(updates[key]) !== JSON.stringify(before[key])
  )
}

/** settings.mutateAgentLaunch: a person's yes for owner-only keys first, then the host's write. */
export async function forkMutateAgentLaunchSettings(
  ctx: GateContext & Pick<RpcContext, 'runtime'>,
  mutation: AgentLaunchSettingsMutation
): Promise<
  Awaited<
    ReturnType<RpcContext['runtime']['parts']['commands']['clientSettings']['mutateAgentLaunch']>
  >
> {
  await forkSettingsRpcPerson(ctx, forkAgentLaunchMutationKeys(ctx, mutation))
  return ctx.runtime.parts.commands.clientSettings.mutateAgentLaunch(mutation)
}

// Passed on to upstream's client-ui.ts, which sits at max-lines (v1.4.314 merge).
export {
  assertTerminalQuickCommandMutationReadableForClient,
  projectTerminalQuickCommandsForClient
} from '../../runtime/rpc/methods/terminal/terminal-quick-command-client-capabilities'
