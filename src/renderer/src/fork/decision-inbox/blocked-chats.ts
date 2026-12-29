// BAD-2153: whether a chat on this computer stopped on an action Auto mode blocked, so the Decision
// inbox shows with idle recovery off too.
import { useSyncExternalStore } from 'react'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

const feed = () => getStructuredAgentSessionStatusFeed({ kind: 'local' })
const subscribe = (listener: () => void): (() => void) => feed().subscribe(listener)

export function forkHasBlockedChats(): boolean {
  return [...feed().getSnapshot().values()].some((summary) => summary.blockedAction !== undefined)
}

export function useForkBlockedChats(): boolean {
  return useSyncExternalStore(subscribe, forkHasBlockedChats)
}
