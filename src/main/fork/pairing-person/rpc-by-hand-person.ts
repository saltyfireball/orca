// BAD-1577, BAD-1734, BAD-1735, BAD-1742 (FORK.md "Owner-only actions"): upstream methods that no
// orca CLI command calls (the app's window calls them over IPC, a paired window and a phone over their
// pairing). The orca CLI's transport calling one is an agent speaking the RPC by hand, on this host
// or over a device's pairing (`--environment`): it waits for a person's yes in the app, and a host
// with no window refuses. The window, a paired window and a phone go at once, as before.
import type { RpcContext } from '../../runtime/rpc/core'
import { isAgentRpcCaller } from '../../runtime/rpc/callers/rpc-caller-identity'
import type { PairingPersonAction } from '../../../shared/fork/pairing-person'
import { forkRequirePairingPerson } from './pairing-person-gate'

type GateContext = Parameters<typeof forkRequirePairingPerson>[0]

/** What one held method asks: the question's action and detail, from the call's params. */
export type ByHandHold = {
  action: PairingPersonAction
  /** Names what the call does; never the call's secrets (a pasted token stays out of it). */
  detail: (params: unknown) => string
}

/** Returns at once for a person; for the orca CLI, after a person's yes. Throws the refusal.
 *  `rpc` names the method family in the question: "the orca CLI on this host, calling the RPC
 *  directly". */
export async function forkByHandPerson(
  ctx: GateContext,
  action: PairingPersonAction,
  rpc: string,
  detail: string
): Promise<void> {
  if (!isAgentRpcCaller(ctx.caller)) {
    return
  }
  const transportAgent =
    ctx.caller?.kind === 'paired-device'
      ? `the orca CLI on a paired computer, calling the ${rpc} RPC directly`
      : `the orca CLI on this host, calling the ${rpc} RPC directly`
  await forkRequirePairingPerson(ctx, action, { transportAgent }, detail)
}

/** Wraps a method list: each method `holds` names asks `forkByHandPerson` before its handler; the
 *  rest are returned as they are. The constraint is plain `object`: a `name: string` one would
 *  widen each `defineMethod` name to string and fail the RPC params parity check. */
export function forkHoldByHandMethods<M extends readonly object[]>(
  methods: M,
  rpc: string,
  holds: Readonly<Record<string, ByHandHold>>
): M[number][] {
  type T = M[number]
  return methods.map((method) => {
    const name = 'name' in method && typeof method.name === 'string' ? method.name : ''
    const hold = Object.hasOwn(holds, name) ? holds[name] : undefined
    if (!hold) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every held method is a one-shot handler.
    const run = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    // A caller the hold does not ask for starts the handler in the same tick, as upstream does:
    // consentSet applies its optimistic setting before its flush, and an await here put a read
    // of the old value in between. The executor turns a thrown refusal into a rejection.
    const handler = (params: unknown, ctx: RpcContext): Promise<unknown> =>
      isAgentRpcCaller(ctx.caller)
        ? forkByHandPerson(ctx, hold.action, rpc, hold.detail(params)).then(() => run(params, ctx))
        : new Promise((resolve) => resolve(run(params, ctx)))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the check.
    return { ...method, handler } as unknown as T
  })
}
