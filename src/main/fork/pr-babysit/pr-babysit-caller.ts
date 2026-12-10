// BAD-1671 (FORK.md "PR babysitter"): `orca babysit` and `orca babysit stop` on a pull request whose
// babysit stopped at its round limit (its row is in the Decision inbox). Start resets the rounds and
// stop takes the row off, as the inbox's answer and Stop do, so an agent's call there waits for a
// person (inbox-source, BAD-1626's rule), refused with no window. A pull request with no stuck
// entry, and the window, a phone and a person's plain shell, go as before.
import type { RpcContext } from '../../runtime/rpc/core'
import type { PairingCallerReport } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from '../pairing-person/pairing-person-rpc'
import { forkPrBabysitStuckKey } from './pr-babysit-hooks'

type CallerContext = Pick<
  RpcContext,
  'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities' | 'runtime'
>

export async function forkPrBabysitStuckPerson(
  ctx: CallerContext,
  params: { pr: string } & PairingCallerReport,
  command: 'orca babysit' | 'orca babysit stop'
): Promise<void> {
  const prKey = await forkPrBabysitStuckKey(params.pr)
  if (prKey) {
    await forkRequireOwnerPerson(
      ctx,
      'inbox-source',
      params,
      `PR ${prKey}: the PR babysitter stopped on it and its row is in the Decision inbox (${command}).`
    )
  }
}
