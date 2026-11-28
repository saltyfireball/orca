// BAD-906: the launch env of a token account. The router asks here on every launch; the command is
// the only place the value lives, and the env patch is the only place it goes.
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { CLAUDE_TOKEN_ENV_VAR } from '../../../shared/fork/claude-token-accounts'
import type { ClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { runClaudeTokenCommand, type ClaudeTokenCommandResult } from './claude-token-command'
import { rememberClaudeTokenStatus } from './claude-token-status'

export const CLAUDE_TOKEN_NO_USAGE_MESSAGE =
  'Usage is not shown for accounts that sign in with a token or key.'

export type ClaudeTokenCommandRunner = (
  command: string,
  env?: NodeJS.ProcessEnv
) => Promise<ClaudeTokenCommandResult>

/** Raised when a launch cannot get its account's value: the launch stops rather than run another account. */
export class ClaudeTokenCommandError extends Error {
  constructor(accountName: string, reason: string) {
    super(
      `The Claude account "${accountName}" signs in from a command, and the command failed. ${reason}. Check it in Settings > Accounts or with \`orca account list\`.`
    )
    this.name = 'ClaudeTokenCommandError'
  }
}

/** Reads the account's value now and returns the one variable it sets; throws a plain error on failure. */
export async function claudeTokenEnvPatch(
  account: Pick<ClaudeManagedAccount, 'id' | 'email' | 'tokenAuth'>,
  env: NodeJS.ProcessEnv,
  run: ClaudeTokenCommandRunner = runClaudeTokenCommand
): Promise<ClaudeEnvPatch> {
  const auth = account.tokenAuth
  if (!auth) {
    return {}
  }
  const result = await run(auth.command, env)
  rememberClaudeTokenStatus(account.id, result)
  if (!result.ok) {
    throw new ClaudeTokenCommandError(account.email, result.message)
  }
  return { [CLAUDE_TOKEN_ENV_VAR[auth.kind]]: result.value }
}
