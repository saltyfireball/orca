// BAD-1577 (FORK.md "Owner-only actions"): spending a Claude usage reset or a Codex reset credit uses
// up an allowance that does not come back. No orca command spends one (the app's button calls it over
// IPC, a paired window and a phone over their pairing), so the orca CLI's transport calling either
// method is an agent speaking the RPC by hand: it waits for a person, as an owner-only setting does.
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import { forkRequirePairingPerson } from './pairing-person-gate'

// One of accounts.ts's own imports, through this one line (v1.4.305 merge: that file is at max-lines).
export { rpcCallerOperationKey } from '../../runtime/rpc/callers/rpc-caller-identity'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

/** The accounts methods that spend a reset, and what the question in the app names. */
export const FORK_RESET_SPEND_METHODS: Readonly<Record<string, string>> = {
  'accounts.useClaudeResetGrant': 'Claude usage reset.',
  'accounts.consumeCodexResetCredit': 'Codex reset credit.'
}

/** Returns at once for a person; for the orca CLI, after a person's yes. Throws the refusal. */
export async function forkResetSpendPerson(ctx: GateContext, detail: string): Promise<void> {
  if (!isAgentRpcCaller(ctx.caller)) {
    return
  }
  const transportAgent =
    ctx.caller?.kind === 'paired-device'
      ? 'the orca CLI on a paired computer, calling the accounts RPC directly'
      : 'the orca CLI on this host, calling the accounts RPC directly'
  await forkRequirePairingPerson(ctx, 'spend-usage-reset', { transportAgent }, detail)
}

/** Hook in accounts.ts: the methods that spend a reset ask `forkResetSpendPerson` first. It wraps
 *  the method list's literal, so its constraint is plain `object`: a `name: string` one would widen
 *  each `defineMethod` name to string and fail the RPC params parity check. */
export function forkHoldResetSpends<M extends readonly object[]>(methods: M): M[number][] {
  type T = M[number]
  return methods.map((method) => {
    const name = 'name' in method && typeof method.name === 'string' ? method.name : ''
    const detail = FORK_RESET_SPEND_METHODS[name]
    if (!detail) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every accounts method is a one-shot handler.
    const spend = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    const handler = async (params: unknown, ctx: RpcContext): Promise<unknown> => {
      await forkResetSpendPerson(ctx, detail)
      return spend(params, ctx)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the check.
    return { ...method, handler } as unknown as T
  })
}
