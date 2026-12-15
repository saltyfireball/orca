// BAD-1823 (FORK.md "Server updates"): upstream's managedServer.update, rollback, recover, stop and
// forget redeploy, stop or unlink a server this desktop deployed over SSH, and an update or stop ends
// its running chats and terminals. Like `orca servers update` (BAD-1683), an agent's `orca
// environment update`, `rollback`, `recover`, `stop` and `forget` wait for a person's yes in the app
// (managed-server), refused with no window or from a paired computer's agent, and do nothing until
// then. The Settings buttons (IPC, no RPC), the window, a phone (upstream's own limits stay) and a
// person's plain shell go as before; status and cancelStop never ask.
import type { RpcContext } from '../../runtime/rpc/core'
import type { PairingCallerReport } from '../../../shared/fork/pairing-person'
import { forkRequireOwnerPerson } from '../pairing-person/pairing-person-rpc'

type HeldParams = PairingCallerReport & {
  selector?: unknown
  force?: unknown
  endInProcessTerminals?: unknown
  pastLiveTerminals?: unknown
  acceptChangedState?: unknown
}

function read(params: unknown): HeldParams {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is read as unknown or by the parsed schema.
  return (params ?? {}) as HeldParams
}

function updateText(p: HeldParams): string {
  if (p.force === true) {
    return p.endInProcessTerminals === true
      ? "update to this desktop's build, past its running chats and terminals, ending terminals it runs itself"
      : "update to this desktop's build, past its running chats and terminals"
  }
  return p.pastLiveTerminals
    ? "update to this desktop's build past its live terminals"
    : "update to this desktop's build"
}

/** What each held method does, in the question; status and cancelStop are not held. */
const HELD: Readonly<Record<string, { command: string; text: (p: HeldParams) => string }>> = {
  'managedServer.update': { command: 'update', text: updateText },
  'managedServer.rollback': { command: 'rollback', text: () => 'roll back to its previous build' },
  'managedServer.recover': {
    command: 'recover',
    text: (p) =>
      p.acceptChangedState === true
        ? 'recover from a failed update, restoring its snapshot over what the rejected build changed'
        : 'recover from a failed update'
  },
  'managedServer.stop': {
    command: 'stop',
    text: () => 'stop it, end its terminals and unlink it'
  },
  'managedServer.forget': { command: 'forget', text: () => 'unlink it from this computer' }
}

/** Waits for a person when an agent asks for a held method; throws the refusal. */
export async function forkManagedServerPerson(
  ctx: Parameters<typeof forkRequireOwnerPerson>[0],
  method: string,
  params: unknown
): Promise<void> {
  const held = Object.hasOwn(HELD, method) ? HELD[method] : undefined
  if (!held) {
    return
  }
  const p = read(params)
  const server = typeof p.selector === 'string' ? p.selector.slice(0, 128) : 'a server'
  await forkRequireOwnerPerson(
    ctx,
    'managed-server',
    p,
    `Server ${server}: ${held.text(p)} (orca environment ${held.command}).`
  )
}

/** Hook in managed-server.ts: each held method asks first; the rest are returned as they are. The
 *  constraint is plain `object`, as in forkHoldByHandMethods, so the RPC params parity check holds. */
export function forkHoldManagedServerMethods<M extends readonly object[]>(methods: M): M[number][] {
  type T = M[number]
  return methods.map((method) => {
    const name = 'name' in method && typeof method.name === 'string' ? method.name : ''
    if (!Object.hasOwn(HELD, name)) {
      return method
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every held method is a one-shot handler.
    const run = (method as unknown as { handler: (params: unknown, ctx: RpcContext) => unknown })
      .handler
    const handler = async (params: unknown, ctx: RpcContext): Promise<unknown> => {
      await forkManagedServerPerson(ctx, name, params)
      return run(params, ctx)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same params and result, awaited after the check.
    return { ...method, handler } as unknown as T
  })
}
