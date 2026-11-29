// BAD-1057: when an app instance takes over a surviving Claude chat, a tool call whose PreToolUse
// hook was waiting for the earlier instance is not run: Claude Code answers it with a hook error
// ("The SDK host reconnected before its PreToolUse hook answered ... No one denied it; retry")
// and the model retries it. The call was cut by the restart, not refused or broken, so the
// journal shows it interrupted rather than failed.
const HOOK_RECONNECT = /The SDK host reconnected before its (?:PreToolUse )?hook answered/

export function isClaudeHookReconnectResult(output: string): boolean {
  return HOOK_RECONNECT.test(output)
}
