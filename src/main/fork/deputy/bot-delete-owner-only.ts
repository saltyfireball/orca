// Fork (BAD-1505, FORK.md "Deputy"): deleting a bot, its home and its chats is the owner's own,
// even for a deputy. Wraps the `bots.delete` handler, whose file sits at max-lines (BAD-1640).
import type { RpcContext } from '../../runtime/rpc/core'
import { ownerOnly } from '../../runtime/rpc/methods/bots-caller-gates'

/** A hard gate the owner's deputy grant does not open. */
export const FORK_BOT_DELETE_REFUSAL =
  'Only your owner deletes a bot, its home or its chats, in Orca. A deputy cannot. Nothing was deleted.'

export function forkOwnerDeletesBot<P, R>(
  handler: (params: P, context: RpcContext) => R
): (params: P, context: RpcContext) => R {
  return (params, context) => {
    ownerOnly(context, FORK_BOT_DELETE_REFUSAL)
    return handler(params, context)
  }
}
