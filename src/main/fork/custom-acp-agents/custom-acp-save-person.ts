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
  | (PairingCallerReport & {
      name: string
      command: string
      args?: string[]
      cwd?: string
      env?: Record<string, string>
      replace?: boolean
    })
  | (PairingCallerReport & { name: string; env: Record<string, string> })
  | (PairingCallerReport & { name: string; names: string[] })

type Kind = 'add' | 'env-set' | 'env-unset'

/** Characters that would not show, or would reorder the text around them. */
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu

const escaped = (char: string) => `\\u{${char.codePointAt(0)!.toString(16)}}`

/** One word of the command as it is: quoted unless plain, so no argument can pass for another line. */
export function forkShownWord(word: string): string {
  const plain = /^[\w@%+=:,./~\\-]+$/.test(word)
  return plain ? word : JSON.stringify(word).replace(UNSEEN, escaped)
}

export const forkShownCommand = (command: string, args: readonly string[]): string =>
  [command.trim(), ...args].map(forkShownWord).join(' ')

/** What the question names (BAD-2078): the agent, its whole command, its working folder and its
 *  variable names, never a value. Nothing is cut: the dialog shows a long text in parts and offers
 *  Allow on the last. */
function detail(params: Save, kind: Kind): string {
  const agent = `Custom agent ${params.name}`
  if (kind === 'add' && 'command' in params) {
    const env = Object.keys(params.env ?? {})
    const run = forkShownCommand(params.command, params.args ?? [])
    return [
      `${agent}${params.replace ? ' (replacing the saved one)' : ''} runs: ${run}`,
      ...(params.cwd ? [`Working folder: ${forkShownWord(params.cwd)}`] : []),
      ...(env.length > 0 ? [`Sets env: ${env.map(forkShownWord).join(', ')}`] : [])
    ].join('\n')
  }
  const names = 'names' in params ? params.names : Object.keys(params.env ?? {})
  const verb = kind === 'env-set' ? 'set' : 'remove'
  return `${agent}: ${verb} env ${names.map(forkShownWord).join(', ')}.`
}

/** Returns at once for a person; for an agent, after a person's yes. Throws the refusal. */
export async function forkCustomAcpSavePerson(
  ctx: RpcContext,
  params: Save,
  kind: Kind
): Promise<void> {
  await forkRequireOwnerPerson(ctx, 'custom-acp-agent', params, detail(params, kind))
}
