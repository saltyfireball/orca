import { chatPaneKeySessionId } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { markdownPreviewLine } from '../../components/markdown/parsing/markdown-preview-line'
import { agentStatusGroup, type AgentListRow } from '../agent-list-rows'
import type { RowThread, ThreadAddress } from './row-thread'

/** A thread as its sheets name it, from a row or an open tab. */
export type ThreadSubject = Readonly<{
  address: ThreadAddress
  thread: RowThread
  /** What keeps it from being marked done is the user's answer. */
  waiting: boolean
  title: string
  /** Fork (BAD-2364): the chat's session; absent for a terminal's agent. */
  chat?: string
}>

export function rowThreadSubject(row: AgentListRow): ThreadSubject | null {
  const { thread, entry } = row
  return thread
    ? {
        address: { hostId: row.hostId, executionHost: entry.executionHost?.id, id: thread.id },
        thread,
        waiting: agentStatusGroup(row.dotState) === 'needs-you',
        title: markdownPreviewLine(row.title) || row.title,
        chat: thread.closed?.chatSessionId ?? chatPaneKeySessionId(entry.agent.paneKey) ?? undefined
      }
    : null
}
