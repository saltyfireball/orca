// Fork hooks for openClaudeStreamJsonConnection (FORK.md "Chat survive consumed hook", "Bot tools
// off Claude's argv"). That upstream file sits at max-lines, so each hook is one changed line and
// all come through one namespace import (BAD-1640).
import type { ProviderChild } from '../provider-process/provider-child'
import { forkChatSurviveConsumed } from './chat-survive/chat-survive-registry'

// Upstream's own, through this import so the file keeps one import line for the fork.
export { withLostProviderOutcome } from '../provider-process/provider-process-exit-status'

// BAD-821: a launch's MCP servers go to Claude in a private file instead of its argv.
export { forkClaudeMcpOffArgv as mcpOffArgv } from './mcp-profiles/mcp-bot-tools-launch'

/** Hands a message to the chat, then moves the chat-survive replay mark past it (SLRM-1394). */
export function forkConsumeClaudeMessage(
  child: ProviderChild | null | undefined,
  message: Record<string, unknown>,
  handlers: { onMessage?: (message: Record<string, unknown>) => void }
): void {
  handlers.onMessage?.(message)
  forkChatSurviveConsumed(child, message)
}
