// BAD-1732 (FORK.md "Accounts on the phone"): the phone's System default row names the login it
// stands for, as the desktop picker's does (BAD-1704). The host sends it in the accounts snapshot.
import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'

type Translate = (key: string, fallback: string) => string

/** The email System default is logged in as, for the provider's current target; host only, since
 *  the host's System default folder is not a WSL distro's. */
export function forkSystemDefaultLogin(
  snapshot: AccountsSnapshot,
  provider: 'claude' | 'codex'
): string | undefined {
  if (provider !== 'claude' || snapshot.rateLimits.claudeTarget.runtime !== 'host') {
    return undefined
  }
  const email = snapshot.claude.systemDefaultEmail
  return typeof email === 'string' && email.trim() ? email.trim() : undefined
}

/** The System default row's subtitle: its login when the host names one, else upstream's line. */
export function forkDefaultSubtitle(
  snapshot: AccountsSnapshot,
  provider: 'claude' | 'codex',
  t: Translate
): string {
  return (
    forkSystemDefaultLogin(snapshot, provider) ??
    t('accounts.screen.agentLogin', "Use the agent's own login")
  )
}
