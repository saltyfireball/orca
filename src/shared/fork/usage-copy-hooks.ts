// Fork hooks for usage-error-copy.ts (BAD-940: Claude token and API key sign-ins). That upstream file
// sits at max-lines, so its Codex auth-error and rate-limit imports come through here with the fork's copy, and each
// of its two Claude switches gives the fork's two kinds one case group (BAD-1640).
import type { UsageCopyTranslate } from '../agent-usage/status-copy/usage-copy-translate'

export {
  formatRateLimitUserFacingError,
  getKnownRateLimitErrorKey
} from '../agent-usage/status-copy/rate-limit-user-facing-error'
export {
  isCodexUsageSignInRequired,
  isCodexUsageUnavailable
} from '../agent-accounts/codex/codex-auth-errors'

type ForkUsageKind = 'api-key-billing' | 'token-no-usage'

/** The status label: token and key sign-ins say what they are, not "unavailable". */
export function forkTokenUsageLabel(kind: ForkUsageKind, t: UsageCopyTranslate): string {
  return kind === 'api-key-billing'
    ? t('fork.claudeToken.apiKeyBilling', 'API key, billed per use')
    : t('fork.claudeToken.noUsage', 'Usage not shown for token accounts')
}

/** The status message beside the label. */
export function forkTokenUsageMessage(kind: ForkUsageKind, t: UsageCopyTranslate): string {
  return kind === 'api-key-billing'
    ? t(
        'fork.claudeToken.apiKeyBillingMessage',
        'This account uses an API key, which has no plan limit. It is billed per use.'
      )
    : t(
        'fork.claudeToken.noUsageMessage',
        'Usage is not shown for token accounts. Plan usage is read from a browser sign-in.'
      )
}
