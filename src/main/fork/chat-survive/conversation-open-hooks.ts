// Fork hooks for upstream's structured-agent-session-conversation-open.ts, which sits at max-lines
// (v1.4.313 merge, BAD-1940): each is one call there.
import type { JournalOpenRecover } from '../../native-chat/agent-session-journal/journal-store-contracts'
import { forkPauseAllKeepsHeldText } from '../pause-all/pause-all-held-notes'
import { chatSurviveKeptWriter } from './chat-survive-kept-writer'
import { waitForChatSurviveRecoveryAtOpen } from './chat-survive-open-wait'

export { forkSettleKeptSchedules } from '../chat-schedules/kept-schedules'
export { noteChatSurviveKeptOpen } from './chat-survive-kept-writer'

/** Whether chat survive keeps this chat's writer: a provider held for adoption, or adopted, is a
 *  kept writer too (BAD-975). Not before startup recovery has claimed a handed-over broker; an
 *  acquisition open runs after that recovery's claims, from the start it makes (BAD-1057). */
export async function forkChatSurviveKeptAtOpen(
  sessionId: string,
  acquisition: boolean
): Promise<boolean> {
  if (!acquisition) {
    await waitForChatSurviveRecoveryAtOpen(sessionId)
  }
  return chatSurviveKeptWriter(sessionId)
}

/** The open's recovery: a worker launch held by pause-all keeps its Task text across a restart
 *  (BAD-818). */
export function forkOpenRecover(sessionId: string, fence: number): { recover: JournalOpenRecover } {
  const keep = forkPauseAllKeepsHeldText(sessionId)
  return { recover: { fence, ...(keep ? { forkKeepUnsent: true as const } : {}) } }
}
