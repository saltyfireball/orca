// BAD-2153 (FORK.md "A chat Auto mode stopped says it needs you"): one Decision inbox row for each
// chat whose published status names a blocked action. The status is the truth; this only remembers
// which chats to read, so windows hear of a change.
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { forkBlockedActionText } from '#shared/fork/blocked-action'
import type { ForkIdleRecoveryInboxItem } from '#shared/fork/idle-recovery-wire'
import {
  notifyForkInboxSourceChanged,
  registerForkInboxSource
} from '../idle-recovery/idle-recovery-sources'

export type BlockedChatReader = (sessionId: string) => AgentSessionStatusSummary | undefined

const blockedChats = new Map<string, string>()
// In memory: the chat's own mark stays, and a restart reads it anew.
const dismissed = new Set<string>()
let installed = false

async function liveReader(): Promise<BlockedChatReader> {
  const { getStructuredAgentSessionHost } =
    await import('../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  return (sessionId) => getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
}

export function blockedActionInboxItems(read: BlockedChatReader): ForkIdleRecoveryInboxItem[] {
  return [...blockedChats.keys()].flatMap((chatId): ForkIdleRecoveryInboxItem[] => {
    const summary = read(chatId)
    const blocked = summary?.blockedAction
    if (!summary || !blocked || dismissed.has(blocked.itemId)) {
      return []
    }
    return [
      {
        chatId,
        kind: 'chat',
        agent: summary.agent,
        title: summary.conversationName || summary.latestPrompt,
        workspace: '',
        worktreeId: summary.workspaceId,
        verdict: 'waiting_user',
        question: `${forkBlockedActionText(blocked)}. The chat stopped without it. Tell it how to go on.`,
        reason: '',
        since: summary.statusStartedAt ?? summary.updatedAt,
        wakes: 0,
        wakeAt: null,
        paused: false,
        source: 'blocked-action'
      }
    ]
  })
}

function install(): void {
  if (installed) {
    return
  }
  installed = true
  registerForkInboxSource({
    id: 'blocked-action',
    items: async () => blockedActionInboxItems(await liveReader()),
    answer: async (chatId, text, asAgent) => {
      const summary = (await liveReader())(chatId)
      if (!summary?.blockedAction) {
        return summary ? 'not-waiting' : null
      }
      const { sendIdleRecoveryAnswer } = await import('../idle-recovery/idle-recovery-wake')
      return sendIdleRecoveryAnswer(chatId, text, { kind: 'chat', agent: summary.agent, asAgent })
    },
    dismiss: async (chatId) => {
      const itemId = blockedChats.get(chatId)
      if (!itemId) {
        return false
      }
      dismissed.add(itemId)
      return true
    }
  })
}

/** Every status a host builds passes here (`forkStructuredStatusSummary`). */
export function forkNoteBlockedAction(
  summary: Pick<AgentSessionStatusSummary, 'sessionId' | 'blockedAction'>
): void {
  const { sessionId } = summary
  const itemId = summary.blockedAction?.itemId
  const known = blockedChats.get(sessionId)
  if (itemId === known) {
    return
  }
  if (known) {
    dismissed.delete(known)
  }
  if (itemId) {
    blockedChats.set(sessionId, itemId)
    install()
  } else {
    blockedChats.delete(sessionId)
  }
  // The caller publishes the status after this returns.
  queueMicrotask(notifyForkInboxSourceChanged)
}
