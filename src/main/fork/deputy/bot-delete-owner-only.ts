// Fork (BAD-1505, FORK.md "Deputy"): deleting a bot, its home and its chats is the owner's own,
// even for a deputy. Wraps the `bots.delete` handler, whose file sits at max-lines (BAD-1640).
// BAD-2073: once the bot is gone its Blackfish Cloud invites follow BAD-2049's owner rule.
import type { BotDeleteParams } from '../../../shared/rpc-contract/bots-params'
import type { RpcContext } from '../../runtime/rpc/core'
import { ownerOnly } from '../../runtime/rpc/methods/bots/access/caller-gates'
import { forkSyncBotShareInvitesAsOwner } from '../blackfish-cloud/bot-share-invite-owner'

/** A hard gate the owner's deputy grant does not open. */
export const FORK_BOT_DELETE_REFUSAL =
  'Only your owner deletes a bot, its home or its chats, in Orca. A deputy cannot. Nothing was deleted.'

type Deleted = { deleted: boolean; forkInviteNote?: string }

export function forkOwnerDeletesBot(
  handler: (params: BotDeleteParams, context: RpcContext) => Promise<Deleted>
): (params: BotDeleteParams, context: RpcContext) => Promise<Deleted> {
  return async (params, context) => {
    ownerOnly(context, FORK_BOT_DELETE_REFUSAL)
    const stored = () =>
      context.runtime.parts.bots.records.list().find((bot) => bot.id === params.botId)
    const before = stored()
    let note: string | undefined
    let answer: Deleted
    try {
      answer = await handler(params, context)
    } finally {
      // Also when a later cleanup step failed: the bot is gone, so its invites have no list to follow.
      if (before && !stored()) {
        note = await forkSyncBotShareInvitesAsOwner(context, params.botId, 'delete')
      }
    }
    return note && before?.shares?.length ? { ...answer, forkInviteNote: note } : answer
  }
}
