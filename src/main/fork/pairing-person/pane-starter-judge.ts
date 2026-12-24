// BAD-1862 (FORK.md "Pairing and device approval need a person", a pane an agent typed into): the
// dispatcher runs every RPC handler with its caller carried down (forkRunAsPaneStarter), so a pane
// any method starts or types into is judged by who called, whatever the method's name.
// Keep electron out of this file: orcad loads it.
import type { RpcContext } from '../../runtime/rpc/core'
import { isPersonCaller } from '../../runtime/rpc/methods/orchestration/access/worker-approval-access'
import { forkChatOfCaller } from '../session-caller/session-caller-process'
import { forkPairingAgentCaller } from './pairing-person-gate'
import { forkRunAsPaneStarter, type PaneStarterJudge } from './terminal-agent-typed'

/** The agent behind a call, in words; null for a person (the window, a phone, a paired window, or
 *  the orca CLI in a person's own shell by its process tree). */
export async function forkPaneTypist(ctx: RpcContext): Promise<string | null> {
  if (isPersonCaller(ctx)) {
    return null
  }
  if (ctx.caller?.kind === 'local-cli') {
    return forkPairingAgentCaller(ctx, {})
  }
  return 'a caller that is not a person (a paired computer, an orchestration run or a plugin)'
}

/** Runs `handler` as the dispatcher would, with its caller judged once, on the first pane it starts.
 *  The reply waits for a judgment the call started, so the caller's process is still there to read. */
export function forkPaneStarterCall<P, C extends RpcContext, R>(
  handler: (params: P, ctx: C, ...rest: never[]) => R,
  params: P,
  ctx: C,
  ...rest: unknown[]
): R {
  let judged: Promise<string | null> | null = null
  const read = async (): Promise<string | null> => {
    const by = await forkPaneTypist(ctx)
    if (by !== null) {
      judge.chat = await forkChatOfCaller(ctx).catch(() => undefined)
    }
    return by
  }
  const judge: PaneStarterJudge = () => (judged ??= read())
  // BAD-1870: a stream's frames arrive from the socket, outside the call; they run as its caller.
  const register = ctx.registerBinaryStreamHandler
  if (register) {
    ctx = {
      ...ctx,
      registerBinaryStreamHandler: (streamId, handler) =>
        register(streamId, (frame) => forkRunAsPaneStarter(judge, () => handler(frame)))
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rest is the streaming emit, passed through as given.
  const out = forkRunAsPaneStarter(judge, () => handler(params, ctx, ...(rest as never[])))
  if (!(out instanceof Promise)) {
    return out
  }
  const settle = async <T>(value: T): Promise<T> => {
    await judged?.catch(() => null)
    return value
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the same promise's value, after the judgment.
  return out.then(settle, async (error: unknown) => {
    await settle(null)
    throw error
  }) as R
}
