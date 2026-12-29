// BAD-2172 (FORK.md "Allow for this session keeps the mode the chat shows").

/**
 * The mode an Ask chat shows after "Allow for this session" on an edit: Claude moved itself to
 * Accept edits for the session, which is no pick, so only its report says so. Undefined while the
 * saved choice stands, or while a pick of Ask has not reached the running agent.
 */
export function forkClaudeSessionAllowMode(
  state: { record: { agent: string }; reportedPermissionMode?: string | null },
  saved: string | null,
  running: string | undefined
): 'accept-edits' | undefined {
  return state.record.agent === 'claude' &&
    saved === 'ask' &&
    running === 'ask' &&
    state.reportedPermissionMode === 'accept-edits'
    ? 'accept-edits'
    : undefined
}
