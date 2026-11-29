// Chat stall (FORK.md): what the renderer derives. Main decides which chats are stalled; the
// renderer finds a row's chat and words the mark.
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { ForkChatStallEntry } from '../../../../shared/fork/chat-stall'
import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/structured-agent-session-projection'

/** The session id of the native chat tab with this pane key; null for any other row. */
export function chatSessionIdForPaneKey(
  tabs: readonly Tab[] | undefined,
  paneKey: string
): string | null {
  // A chat's pane key names its conversation, not the tab it shows in.
  const sessionId = chatPaneKeySessionId(paneKey)
  const tab =
    sessionId === null
      ? undefined
      : (tabs ?? []).find((t) => t.contentType === 'agent-session' && t.entityId === sessionId)
  return tab?.entityId ?? null
}

/** Whole minutes since the chat last recorded provider output, never negative. */
export function chatStallQuietMinutes(entry: ForkChatStallEntry, now: number): number {
  return Math.max(0, Math.floor((now - entry.quietSince) / 60_000))
}

/** Wake only helps a provider that is in the stopped state. */
export function chatStallCanWake(entry: ForkChatStallEntry): boolean {
  return entry.liveness === 'stopped'
}
