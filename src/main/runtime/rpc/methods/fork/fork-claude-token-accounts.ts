// BAD-906 (FORK.md): add a Claude account that signs in from a token or key its command prints, and
// check that the commands answer. Each host answers for its own accounts, so the CLI reaches a
// server's accounts through that server's runtime (`--environment`).
import { defineMethod } from '../../core'
import type { OrcadFeature } from '../../startup/orcad-readiness'
import { ForkClaudeTokenAddParams } from '../../../../../shared/fork/claude-token-accounts'
import { claudeTokenAccountService } from '../../../../fork/claude-token-accounts/claude-token-account-host'

const requires = ['accounts'] satisfies OrcadFeature[]

export const FORK_CLAUDE_TOKEN_ACCOUNT_METHODS = [
  defineMethod({
    name: 'fork.claudeTokenAccount.add',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ForkClaudeTokenAddParams,
    requires,
    handler: async (params, { clientKind }) => {
      if (clientKind === 'mobile') {
        throw new Error('Add Claude accounts on the computer or server that runs them.')
      }
      return claudeTokenAccountService().addTokenAccount(params)
    }
  }),
  defineMethod({
    name: 'fork.claudeTokenAccount.check',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    requires,
    handler: async () => claudeTokenAccountService().checkTokenAccounts()
  })
] as const
