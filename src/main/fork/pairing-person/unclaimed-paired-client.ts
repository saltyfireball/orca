// BAD-1824 (FORK.md "Owner-only actions need a person"): a paired caller is a person only when it
// shows it is one (a phone, or a window that declares the person-approvals claim; isPersonCaller).
// Any other paired client is the orca CLI or a script there, and this host cannot read the
// processes behind it, so leaving the agent marker out gains it nothing: it is asked here, as an
// agent's shell on this host is (BAD-1781).
import type { RpcContext } from '../../runtime/rpc/core'

type CallerOnly = Pick<RpcContext, 'caller'>
type PersonCaller = Pick<RpcContext, 'caller' | 'clientKind'>

const UNCLAIMED_PAIRED_CLIENT =
  "a paired computer's orca CLI or another client there that is not its Orca window (it may be an agent)"

/** The agent, in words, for a paired caller the person check did not prove; null otherwise. */
export function forkUnclaimedPairedClient(ctx: CallerOnly): string | null {
  return ctx.caller?.kind === 'paired-device' ? UNCLAIMED_PAIRED_CLIENT : null
}

/** Where the person acts instead: on this host their own terminal; over a pairing their window or
 *  phone, since the paired computer's terminal is the CLI this question stops. */
export function forkPersonWayRound(ctx: CallerOnly): string {
  return ctx.caller?.kind === 'paired-device'
    ? 'Ask the user to do it in the Orca window of their paired computer or on their phone'
    : 'Ask the user to run the command in their own terminal'
}

/** The person the check let through, in words; since BAD-1824 a paired one is a phone or a window. */
export function forkPersonLabel(ctx: PersonCaller, terminalHandle: string | undefined): string {
  if (ctx.caller?.kind === 'desktop') {
    return 'the Orca window'
  }
  if (ctx.caller?.kind === 'paired-device') {
    return ctx.clientKind === 'mobile' ? 'a paired phone' : 'a paired window'
  }
  return terminalHandle ? `a person in terminal ${terminalHandle}` : 'a shell outside Orca'
}
