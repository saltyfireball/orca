// BAD-940: plan usage of an account that signs in from a token or key.
// - API key: there is no plan limit, so the row says it is billed per use.
// - Subscription token: the usage call is tried with the token itself. A long-lived token from
//   `claude setup-token` is limited to inference, so the call is normally refused for its scope; then
//   the numbers of the host's browser sign-in are shown instead, or "not shown for token sign-ins"
//   when there is none. The value is read only for the call and never kept or put in a message.
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { fetchClaudeOAuthUsage } from '../../rate-limits/providers/claude/claude-oauth-usage-request'
import { classifyClaudeOAuthUsageError } from '../../rate-limits/providers/claude/claude-usage-error-classification'
import { makeClaudeUsageResult } from '../../rate-limits/providers/claude/claude-usage-result'
import type { ClaudeRateLimitFetchOptions } from '../../rate-limits/providers/claude/claude-usage-fetch-options'

export const CLAUDE_API_KEY_BILLING_MESSAGE = 'API key, billed per use'
export const CLAUDE_TOKEN_NO_USAGE_MESSAGE = 'Usage not shown for token sign-ins'

/** The usage preparation field of a token account; empty for any other account. */
export function claudeTokenUsageMarker(
  account: Pick<ClaudeManagedAccount, 'id' | 'tokenAuth'> | undefined
): Pick<ClaudeRuntimeAuthPreparation, 'tokenUsage'> {
  return account?.tokenAuth
    ? { tokenUsage: { accountId: account.id, kind: account.tokenAuth.kind } }
    : {}
}

type FetchUsage = (options?: ClaudeRateLimitFetchOptions) => Promise<ProviderRateLimits>

export async function fetchClaudeTokenUsage(
  options: ClaudeRateLimitFetchOptions,
  fetchUsage: FetchUsage
): Promise<ProviderRateLimits> {
  const marker = options.authPreparation?.tokenUsage
  if (!marker) {
    return fetchUsage(options)
  }
  if (marker.kind === 'api-key') {
    return makeClaudeUsageResult('error', CLAUDE_API_KEY_BILLING_MESSAGE, {
      failureKind: 'api-key-billing',
      attemptedSources: []
    })
  }
  const router = getClaudeProfileRouter()
  let token: string | undefined
  try {
    token = (await router?.tokenEnvPatch(marker.accountId))?.CLAUDE_CODE_OAUTH_TOKEN
  } catch (error) {
    // The message names the failing command and never the value.
    return makeClaudeUsageResult(
      'error',
      error instanceof Error ? error.message : 'The command failed.',
      {
        failureKind: 'usage-unavailable',
        attemptedSources: []
      }
    )
  }
  if (!token) {
    return noTokenUsage()
  }
  try {
    return await fetchClaudeOAuthUsage(token, options.signal)
  } catch (error) {
    const { failureKind } = classifyClaudeOAuthUsageError(error)
    // Refused for scope or sign-in: the token cannot read usage, so show the browser sign-in's.
    if (failureKind === 'missing-scope' || failureKind === 'stale-token') {
      return pooledUsage(options, fetchUsage)
    }
    return makeClaudeUsageResult('error', 'Claude usage is unavailable.', {
      failureKind,
      attemptedSources: ['oauth']
    })
  }
}

async function pooledUsage(
  options: ClaudeRateLimitFetchOptions,
  fetchUsage: FetchUsage
): Promise<ProviderRateLimits> {
  const router = getClaudeProfileRouter()
  if (!router) {
    return noTokenUsage()
  }
  const system: ClaudeRuntimeAuthPreparation = {
    configDir: router.systemDefaultHome(),
    envPatch: {},
    provenance: 'system'
  }
  const pooled = await fetchUsage({ ...options, authPreparation: system })
  return pooled.status === 'ok' ? pooled : noTokenUsage()
}

function noTokenUsage(): ProviderRateLimits {
  return makeClaudeUsageResult('error', CLAUDE_TOKEN_NO_USAGE_MESSAGE, {
    failureKind: 'token-no-usage',
    attemptedSources: []
  })
}
