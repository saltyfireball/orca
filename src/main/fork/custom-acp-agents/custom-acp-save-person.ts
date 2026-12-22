// FORK.md "Custom ACP agents" (BAD-2053): a saved custom agent is a program the host runs for every
// chat and bot on it, and since BAD-2042 a bot can be put on one by name. `orca agent custom add`
// and `env set|unset` saved for any caller, so an agent could point a saved agent at any program (or
// change its env) and move a shared bot onto it, which then ran with the bot's grants. From an
// agent's shell these now wait for a person's yes in the app; a host with no window refuses. A
// person's own terminal, the window and a phone save at once; list, remove and starting a chat stay
// open.
import type { RpcContext } from '../../runtime/rpc/core'
import type { PairingCallerReport } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from '../pairing-person/pairing-person-rpc'

type Save =
  | (PairingCallerReport & { name: string; command: string; args?: string[]; replace?: boolean })
  | (PairingCallerReport & { name: string; env: Record<string, string> })
  | (PairingCallerReport & { name: string; names: string[] })

type Kind = 'add' | 'env-set' | 'env-unset'

const cap = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text)

/** What the question names: the agent and its program, or the variable names, never a value. */
function detail(params: Save, kind: Kind): string {
  const agent = `Custom agent ${params.name}`
  if (kind === 'add' && 'command' in params) {
    const run = cap([params.command, ...(params.args ?? [])].join(' '), 300)
    return `${agent}${params.replace ? ' (replacing the saved one)' : ''} runs: ${run}`
  }
  const names = 'env' in params ? Object.keys(params.env) : 'names' in params ? params.names : []
  const verb = kind === 'env-set' ? 'set' : 'remove'
  return `${agent}: ${verb} env ${cap(names.join(', '), 300)}.`
}

/** Returns at once for a person; for an agent, after a person's yes. Throws the refusal. */
export async function forkCustomAcpSavePerson(
  ctx: RpcContext,
  params: Save,
  kind: Kind
): Promise<void> {
  await forkRequireOwnerPerson(ctx, 'custom-acp-agent', params, detail(params, kind))
}
