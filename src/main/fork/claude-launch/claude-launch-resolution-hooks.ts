// Fork hooks for upstream's claude-structured-launch-resolution.ts, which sits at its line budget
// (v1.4.311 merge): its fork imports come through this one module.
import { noteClaudeLaunchAuth } from '../claude-launch-auth/claude-stray-auth'
import { restoreShellClaudeAuthOnSystemDefault } from '../claude-launch-auth/claude-system-shell-auth'
import { forkReadOnlyClaudeOptions } from '../background-runs/read-only-claude-options'
import { forkPauseAllClaudeHooks } from '../pause-all/pause-all-claude-self-wake'
import { prepareClaudeLaunchAccount } from '../../claude/structured/launch/claude-launch-account'
import { claudeBotSessionOptions } from '../../claude/structured/launch/claude-bot-session-options'

export { withSessionMcpToolsEnv } from '../../mcp-servers/session-mcp-tools'
export { forkMcpClaudeExtraArgs as mcpArgs } from '../mcp-profiles/mcp-claude-launch'
export { forkClaudeAllowAccountSwitchArgs as allowSwitchArgs } from '../claude-account-move/claude-account-switch-resume'

type LaunchAccountArgs = Parameters<typeof prepareClaudeLaunchAccount>

/** Upstream's launch account, told the chat so a moved one launches under its pin (SLRM-1503). */
export const launchAccount = (
  router: LaunchAccountArgs[0],
  env: LaunchAccountArgs[1],
  recordHome: LaunchAccountArgs[2],
  record: { sessionId: string },
  followDesktopSelection: boolean
): ReturnType<typeof prepareClaudeLaunchAccount> =>
  prepareClaudeLaunchAccount(router, env, recordHome, record.sessionId, followDesktopSelection)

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

type BotOptionsArgs = Parameters<typeof claudeBotSessionOptions>

/** BAD-818: upstream's bot session options (its import moved here in the v1.4.314 merge, for
 *  max-lines), with Pause all's Claude self-wake hooks. BAD-2128: a read-only run's are fitted to
 *  the user's own launch arguments and an enterprise MCP policy. */
export async function botOptions(
  basis: BotOptionsArgs[0] & { record: { sessionId: string } },
  cwd: string,
  userArgs: Readonly<Record<string, string | null>>,
  ...rest: BotOptionsArgs extends [unknown, ...infer Rest] ? Rest : never
): Promise<Awaited<ReturnType<typeof claudeBotSessionOptions>>> {
  const { sessionId } = basis.record
  const options = await claudeBotSessionOptions(basis, ...rest)
  const fitted = basis.readOnly
    ? await forkReadOnlyClaudeOptions(options, { sessionId, cwd, userSettings: userArgs.settings })
    : options
  return forkPauseAllClaudeHooks(sessionId, fitted)
}
