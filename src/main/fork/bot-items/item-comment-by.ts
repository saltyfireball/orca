// Fork (BAD-1152, FORK.md "Custom ACP agents"): who wrote the item comments an item mail carries,
// from the host's record of each comment event, for a custom ACP agent's
// `_meta.orca.author.commentBy`. Kept in the mail's host-written payload; never from text.
import type { BotItemActor } from '../../../shared/bots/items/bot-items'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { FORK_OWNER_TOKEN_DEVICE } from '../../../shared/fork/owner-token'
import { forkOwnerMarkedDeviceName } from '../device-approval/owner-device-marks'
import type { MessageRow } from '../../runtime/orchestration/db/orchestration-records'

/** `owner`: typed in this computer's own window, or on a phone the owner marked as theirs. `owner-token`: posted with the owner token.
 *  `device`: a paired device. `bot`: a bot's comment. `unknown`: anything else, or a mix. */
export const FORK_ITEM_COMMENT_BY = ['owner', 'owner-token', 'device', 'bot', 'unknown'] as const
export type ForkItemCommentBy = (typeof FORK_ITEM_COMMENT_BY)[number]

function commentByOf(actor: BotItemActor | undefined): ForkItemCommentBy {
  if (actor?.kind === 'bot') {
    return 'bot'
  }
  if (actor?.kind !== 'owner') {
    return 'unknown'
  }
  // Only a write the host recorded as this computer's own window.
  if (actor.device === undefined) {
    return actor.window === true ? 'owner' : 'unknown'
  }
  if (actor.device === FORK_OWNER_TOKEN_DEVICE) {
    return 'owner-token'
  }
  // A phone the owner marked as theirs (read when the mail is built), as its turns read.
  return forkOwnerMarkedDeviceName(actor.device) !== null ? 'owner' : 'device'
}

/** The payload field an item mail gets when it carries comments: the one writer they share, else
 *  `unknown`. */
export function forkItemMailCommentBy(
  changes: readonly { event: { kind: string; actor?: BotItemActor } }[]
): { forkCommentBy?: ForkItemCommentBy } {
  const by = new Set(
    changes
      .filter(({ event }) => event.kind === 'commented')
      .map(({ event }) => commentByOf(event.actor))
  )
  if (by.size === 0) {
    return {}
  }
  return { forkCommentBy: by.size === 1 ? [...by][0]! : 'unknown' }
}

/** The body field an item mail's chat message gets, read from its host-written payload. */
export function forkItemCommentByOf(message: Pick<MessageRow, 'from_handle' | 'payload'>): {
  forkItemCommentBy?: ForkItemCommentBy
} {
  if (message.from_handle !== BOT_ITEM_MAIL_SENDER || !message.payload) {
    return {}
  }
  try {
    const payload: unknown = JSON.parse(message.payload)
    const by =
      typeof payload === 'object' && payload !== null && 'forkCommentBy' in payload
        ? payload.forkCommentBy
        : undefined
    const known = FORK_ITEM_COMMENT_BY.find((kind) => kind === by)
    return known ? { forkItemCommentBy: known } : {}
  } catch {
    return {}
  }
}
