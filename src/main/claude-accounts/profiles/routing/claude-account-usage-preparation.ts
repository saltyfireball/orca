import { claudeTokenUsageMarker } from '../../../fork/claude-token-accounts/claude-token-usage'
import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'

/** Usage reads use the same login route as account launches. */
export function claudeAccountUsagePreparation(
  router: Pick<
    ClaudeProfileRouter,
    'coveredBySystemDefault' | 'systemDefaultHome' | 'accountHome' | 'savedAccount'
  >,
  accountId: string
): ClaudeRuntimeAuthPreparation {
  if (
    accountId === HOST_SYSTEM_DEFAULT_USAGE_IDS.claude ||
    router.coveredBySystemDefault(accountId)
  ) {
    // Setting CLAUDE_CONFIG_DIR for System default changes its Keychain identity.
    return {
      configDir: router.systemDefaultHome(),
      envPatch: {},
      provenance: 'system',
      // An email-only login match is not proof this is the saved account's own reading.
      readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
    }
  }
  const home = router.accountHome(accountId)
  return {
    configDir: home,
    envPatch: { CLAUDE_CONFIG_DIR: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null },
    // BAD-906/BAD-940: a token account has no folder login; its usage is read by its own path.
    ...claudeTokenUsageMarker(router.savedAccount(accountId))
  }
}
