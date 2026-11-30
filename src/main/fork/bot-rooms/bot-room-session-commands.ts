// Fork (BAD-1140, FORK.md "Bot rooms from the CLI"): a room's sessions take no slash command over the
// conversation-command RPC, as structured send takes no text there; Orca's own boundary compaction
// calls the chat host directly and is not refused.

/** Throws for a room session (`bot-group-...`), the same way structured send refuses one. */
export function refuseForkBotGroupConversationCommand(sessionId: string): void {
  if (sessionId.startsWith('bot-group-')) {
    throw new Error(
      "A group room's sessions take no commands; send through the group conversation to keep its audience and provenance."
    )
  }
}
