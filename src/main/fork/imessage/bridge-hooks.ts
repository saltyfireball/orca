// Fork (BAD-1789): imessage-bridge.ts sits at its line budget, so its upstream `canonicalPeer`
// import and the fork's self-chat checks come through this one import line (BAD-1640's form).
import { forkIMessageSelfChatRefuses, forkIMessageTakesPerson } from './imessage-self-chat-person'

export { canonicalPeer } from '../../../shared/imessage-address'

/** A self-chat is offered no prompt code, so it answers none. */
export const forkTakesPerson = forkIMessageTakesPerson

/** Whether a message stock would start a turn with (`stock`) may start one; a self-chat one is
 *  refused and logged. The bridge passes its own test in, so the hook stays one call. */
export function forkTakesTurn(dedicated: boolean, stock: boolean): boolean {
  return stock && !forkIMessageSelfChatRefuses(dedicated, 'turn')
}
