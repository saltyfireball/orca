// Claude Code 2.1.341 and the sessions Orca moves between accounts (BAD-1673, FORK.md "Move Claude
// chats to another account"). From 2.1.341, `claude --print --resume` stops before it continues a
// session another account or an API key started, unless `--allow-account-switch` is passed (print
// mode only); an interactive `claude --resume` shows "This session belongs to another account" and
// sends nothing, unless CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1 is set. Orca moves sessions by design:
// the limit carry-on and the person's move pin a native chat to another account (SLRM-1503,
// BAD-1059), upstream's automatic switching continues a chat or restarts a terminal agent on the
// next account. Each of those resumes is Orca's own launch after Orca's own switch, so it says so.
// A session a person starts in a terminal is never touched.
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  type ClaudeCliFlag,
  type ClaudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../../claude/cli-capabilities/claude-cli-flag-support'

/** The first Claude Code that stops a resumed session of another account without it. */
export const CLAUDE_ALLOW_ACCOUNT_SWITCH_FLAG: ClaudeCliFlag = {
  option: '--allow-account-switch',
  firstVersion: '2.1.341'
}

export const CLAUDE_ACCOUNT_DIALOG_ENV = 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG'

/** Hook: `claude-structured-launch-resolution.ts`. A native chat's account is Orca's routing at
 *  every launch (the host's selection, the chat's pin, an automatic switch or the limit carry-on),
 *  and no person sees a print-mode stop, so an Orca resume of one passes the flag where the
 *  installed claude takes it. A fresh start (no transcript to resume) and an older claude get
 *  nothing; a version not learned in budget leaves it out. */
export async function forkClaudeAllowAccountSwitchArgs(
  resumesTranscript: boolean,
  deps: { cliFlags?: Pick<ClaudeCliFlagSupport, 'check'> },
  launch: ClaudeCliLaunch
): Promise<Readonly<Record<string, null>>> {
  if (!resumesTranscript || !deps.cliFlags) {
    return {}
  }
  const fact = await deps.cliFlags.check(
    CLAUDE_ALLOW_ACCOUNT_SWITCH_FLAG,
    launch,
    CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS
  )
  return fact === 'supported' ? { 'allow-account-switch': null } : {}
}

/** Hook: the terminal restarts Orca makes on another account after its own switch
 *  (`automatic-pane-move.ts`, `claude-running-pane-account-move.ts`). The restart is interactive,
 *  where the flag does not work, so a Claude terminal gets the variable; a claude older than
 *  2.1.341 does not read it, so its launch runs as before. */
export function forkClaudeAccountSwitchRestartEnv(
  agent: TuiAgent
): Readonly<Record<string, string>> | undefined {
  return agent === 'claude' ? { [CLAUDE_ACCOUNT_DIALOG_ENV]: '1' } : undefined
}

/** Hook: `restart-agent-pane-in-place.ts` builds the resume's environment here: a caller's `env`
 *  on top, and the variable above for a Claude pane upstream's automatic pane move restarts (the one
 *  restart that passes `useSelectedAccount`, since v1.4.304). */
export function forkPaneRestartEnv<E extends Readonly<Record<string, string>> | undefined>(
  session: {
    agent: TuiAgent
    env?: Readonly<Record<string, string>>
    useSelectedAccount?: true
  },
  env: E
): E | Record<string, string> {
  const switched = session.useSelectedAccount
    ? forkClaudeAccountSwitchRestartEnv(session.agent)
    : undefined
  return switched || session.env ? { ...env, ...switched, ...session.env } : env
}

/** The same for the host's move of its running Claude terminals, which are all Claude. */
export const FORK_CLAUDE_SWITCH_RESTART_ENV: Readonly<Record<string, string>> = {
  [CLAUDE_ACCOUNT_DIALOG_ENV]: '1'
}
