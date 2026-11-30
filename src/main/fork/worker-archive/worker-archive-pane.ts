// Worker archive (FORK.md, BAD-1055): the chat session a worker's structured pane belongs to.
const CHAT_PANE = 'structured-agent-session-'

/** The chat session a structured pane belongs to, whatever tab shows it now; null for a terminal pane. */
export function chatSessionOfPane(paneKey: string | null | undefined): string | null {
  if (!paneKey?.startsWith(CHAT_PANE)) {
    return null
  }
  const end = paneKey.indexOf(':')
  return paneKey.slice(CHAT_PANE.length, end === -1 ? undefined : end) || null
}
