// BAD-906: add a Claude account that signs in from a token or key its command prints, and check
// which commands answer. Neither the value nor anything it was read from is saved.
import { randomUUID } from 'node:crypto'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { ForkClaudeTokenAddParamsValue } from '../../../shared/fork/claude-token-accounts'
import type { ClaudeAccountSelection } from '../../claude-accounts/selection/claude-account-selection'
import type { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeTokenCommandResult } from './claude-token-command'
import { rememberClaudeTokenStatus } from './claude-token-status'

const HOST = { runtime: 'host' as const }

export type ClaudeTokenAccountDeps = {
  selection: Pick<ClaudeAccountSelection, 'list' | 'saveSettings'>
  settings: () => { claudeManagedAccounts: ClaudeManagedAccount[] }
  runtimeAuth: Pick<
    ClaudeRuntimeAuthService,
    'prepareAccountFolder' | 'removeAccountFolder' | 'syncForCurrentSelection'
  >
  router: Pick<ClaudeProfileRouter, 'runTokenCommand'>
  select: (accountId: string) => Promise<ClaudeRateLimitAccountsState>
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/** Checks the command first: a name whose command does not answer is refused, and nothing is saved. */
export async function addClaudeTokenAccount(
  deps: ClaudeTokenAccountDeps,
  params: ForkClaudeTokenAddParamsValue
): Promise<ClaudeRateLimitAccountsState> {
  const accounts = deps.settings().claudeManagedAccounts
  if (accounts.some((account) => sameName(account.email, params.name))) {
    throw new Error(`A Claude account named "${params.name}" already exists.`)
  }
  const answer: ClaudeTokenCommandResult = await deps.router.runTokenCommand(params.command)
  if (!answer.ok) {
    throw new Error(`The command did not answer, so nothing was added. ${answer.message}.`)
  }
  const accountId = randomUUID()
  const folder = await deps.runtimeAuth.prepareAccountFolder(accountId, HOST)
  const now = Date.now()
  try {
    deps.selection.saveSettings({
      claudeManagedAccounts: [
        ...deps.settings().claudeManagedAccounts,
        {
          id: accountId,
          email: params.name,
          managedAuthPath: folder.readPath,
          managedAuthRuntime: 'host',
          wslDistro: null,
          wslLinuxAuthPath: null,
          authMethod: 'unknown',
          tokenAuth: { kind: params.kind, command: params.command },
          createdAt: now,
          updatedAt: now,
          lastAuthenticatedAt: now
        }
      ]
    })
  } catch (error) {
    await deps.runtimeAuth.removeAccountFolder(accountId, HOST).catch(() => {})
    throw error
  }
  rememberClaudeTokenStatus(accountId, answer, now)
  await deps.runtimeAuth.syncForCurrentSelection(HOST)
  return params.select ? deps.select(accountId) : deps.selection.list()
}

/** Runs every token account's command once and remembers whether it answered. */
export async function checkClaudeTokenAccounts(
  deps: Pick<ClaudeTokenAccountDeps, 'settings' | 'router' | 'selection'>
): Promise<ClaudeRateLimitAccountsState> {
  await Promise.all(
    deps.settings().claudeManagedAccounts.map(async (account) => {
      if (account.tokenAuth) {
        rememberClaudeTokenStatus(
          account.id,
          await deps.router.runTokenCommand(account.tokenAuth.command)
        )
      }
    })
  )
  return deps.selection.list()
}
