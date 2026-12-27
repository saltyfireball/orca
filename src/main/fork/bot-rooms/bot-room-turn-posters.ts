// Fork (BAD-1150, FORK.md "Custom ACP agents"): the posts a room turn serves, as the host recorded
// them, for a custom ACP agent's `_meta.orca.author.poster`. Never from a post's text.
import type { BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import type { BotRoomPostTypedBy, BotRoomTurnPost } from '../../../shared/fork/bot-room-turn-poster'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../../runtime/rpc/callers/rpc-caller-identity'

/** Where the owner typed a room post: this computer's window, or a person on a paired device. An
 *  agent's CLI, the owner token and any other caller record nothing, which reads `unknown`. */
export function forkBotRoomPostTypedBy(
  caller: RpcCallerIdentity | undefined
): BotRoomPostTypedBy | undefined {
  if (caller?.kind === 'desktop') {
    return { by: 'host' }
  }
  return caller?.kind === 'paired-device' && !isAgentRpcCaller(caller)
    ? { by: 'device', deviceId: caller.deviceId }
    : undefined
}

type Post = Pick<
  BotGroupMessage,
  | 'author'
  | 'automationRun'
  | 'fromItems'
  | 'fromReports'
  | 'fromPost'
  | 'viaOwnerToken'
  | 'forkTypedBy'
>

function postOf(post: Post): BotRoomTurnPost {
  if (post.automationRun) {
    return { poster: 'automation' }
  }
  if (post.fromReports) {
    return { poster: 'report' }
  }
  if (post.fromItems) {
    return { poster: 'item' }
  }
  if (post.fromPost || post.author.kind === 'bot') {
    return { poster: 'bot' }
  }
  // The owner's post: only one typed at this computer's window is the owner's; a paired device's
  // is only if the owner marked it, read when the turn is sent. The owner token's never is.
  const typed = post.viaOwnerToken ? undefined : post.forkTypedBy
  if (typed?.by === 'host') {
    return { poster: 'owner' }
  }
  return typed?.by === 'device'
    ? { poster: 'unknown', deviceId: typed.deviceId }
    : { poster: 'unknown' }
}

/** The posts a member's turn serves: the post, and a hand-off when a member's reply woke it. */
export function botRoomTurnPosts(
  message: Pick<BotGroupMessage, 'mentioned'> & Post,
  original: Post
): BotRoomTurnPost[] {
  return [
    ...(message.mentioned ? [{ poster: 'handoff' as const }] : []),
    ...(message !== original ? [postOf(message)] : []),
    postOf(original)
  ]
}
