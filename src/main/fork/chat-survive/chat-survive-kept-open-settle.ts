// BAD-975: a chat opened while its broker was held for adoption settled nothing, since that broker's
// provider was the writer still running its turn. When the adoption then fails (a refused launch,
// a claim nothing took, a broker that went), the turn was cut after all: it settles here as any
// gone run's does, with the open recovery the kept open skipped.
import type { StructuredAgentSessionAttachContext } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import { settleGoneStructuredAgentSessionGeneration } from '../../native-chat/agent-session-wire/host/structured-agent-session-conversation-open'
import { recoverStructuredAgentSessionKeptOpen } from '../../native-chat/agent-session-wire/host/structured-agent-session-kept-at-open'
import { chatSurviveAdoptedLive, takeChatSurviveKeptOpen } from './chat-survive-kept-writer'

export async function settleChatSurviveKeptOpen(
  context: StructuredAgentSessionAttachContext,
  sessionId: string
): Promise<void> {
  const open = context.sessions.get(sessionId)
  if (!open || chatSurviveAdoptedLive(sessionId)) {
    return
  }
  const since = takeChatSurviveKeptOpen(open)
  // A child that started since owns the chat; its attach settled the earlier run's work.
  if (since === null || open.child) {
    return
  }
  await context.serialize(sessionId, async () => {
    const fence = context.deps.store.getConversation(sessionId)?.currentFence
    if (fence === undefined || context.sessions.get(sessionId) !== open || open.child) {
      return
    }
    await settleGoneStructuredAgentSessionGeneration(context.deps, sessionId, open)
    await recoverStructuredAgentSessionKeptOpen(open.journal, fence, since)
  })
}
