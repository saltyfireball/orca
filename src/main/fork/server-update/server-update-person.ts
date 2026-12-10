// BAD-1683 (FORK.md "Server updates"): which build a server runs is the owner's choice. An agent's
// `orca servers update` and `rollback` on a desktop, and a server's own fork.serverUpdate.apply and
// rollback asked by an agent, wait for a person's yes in the app (server-update), refused with no
// window or from a paired computer's agent; nothing starts until then. The window, a phone, a
// person's plain shell, a paired desktop's own update run and the automatic update the owner
// switched on (which calls no RPC) go as before.
import type { RpcContext } from '../../runtime/rpc/core'
import type { PairingCallerReport } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from '../pairing-person/pairing-person-rpc'

type CallerContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
>

type Install = { version?: string; allowDowngrade?: boolean; now?: boolean }

function installText(install: Install): string {
  return [
    install.version ? `version ${install.version}` : 'its previous build',
    ...(install.allowDowngrade ? ['older than the running one allowed'] : []),
    ...(install.now ? ['without waiting for running turns'] : [])
  ].join(', ')
}

export async function forkServerUpdatePerson(
  ctx: CallerContext,
  report: PairingCallerReport,
  target: string,
  install: Install,
  command: string
): Promise<void> {
  await forkRequireOwnerPerson(
    ctx,
    'server-update',
    report,
    `${target}: ${installText(install)} (${command}).`
  )
}
