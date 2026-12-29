// BAD-2172 (FORK.md "Allow for this session keeps the mode the chat shows"): one of Claude's own
// suggestions behind "Allow for this session" can be a change of permission mode.
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeSession } from '../../claude/structured/claude-structured-session-state'

type ModeFacts = Pick<ClaudeSession, 'reportedOptions'> &
  Partial<Pick<ClaudeSession, 'orderedPermissionMode' | 'launchIntent'>>

/** Whether Claude runs Ask, by its own report in wire order, else by what the chat was started in. */
function runsAsk(session: ModeFacts): boolean {
  const reported =
    session.orderedPermissionMode?.() ?? session.reportedOptions.reportedPermissionMode
  return typeof reported === 'string'
    ? reported === 'ask'
    : session.launchIntent?.permissionMode === 'default'
}

/** Only an Ask chat moves, and only to Accept edits, which its pill then shows. From Auto, Full
 *  access or Plan the switch would narrow or leave the mode the chat still names. */
export function forkSessionSuggestions(
  suggestions: readonly PermissionUpdate[],
  session: ModeFacts
): PermissionUpdate[] {
  return suggestions.filter(
    (suggestion) =>
      suggestion.type !== 'setMode' || (suggestion.mode === 'acceptEdits' && runsAsk(session))
  )
}
