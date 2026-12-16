// Fork hooks for upstream's claude-structured-launch-resolution.ts, which sits at its line budget
// (v1.4.311 merge): its fork imports come through this one module.
import { noteClaudeLaunchAuth } from '../claude-launch-auth/claude-stray-auth'
import { restoreShellClaudeAuthOnSystemDefault } from '../claude-launch-auth/claude-system-shell-auth'

export { forkMcpClaudeExtraArgs as mcpArgs } from '../mcp-profiles/mcp-claude-launch'
export { forkPauseAllClaudeHooks } from '../pause-all/pause-all-claude-self-wake'
export { forkClaudeAllowAccountSwitchArgs as allowSwitchArgs } from '../claude-account-move/claude-account-switch-resume'

/** BAD-1202: System default with no login of its own runs on the shell's token, as plain claude.
 *  BAD-1192: then records what this launch signs in with, so a provider that got other auth shows. */
export async function launchAuth(
  sessionId: string,
  env: Parameters<typeof restoreShellClaudeAuthOnSystemDefault>[0],
  sources: Parameters<typeof restoreShellClaudeAuthOnSystemDefault>[1],
  account: Parameters<typeof restoreShellClaudeAuthOnSystemDefault>[2]
): Promise<void> {
  noteClaudeLaunchAuth(
    sessionId,
    env,
    await restoreShellClaudeAuthOnSystemDefault(env, sources, account)
  )
}
