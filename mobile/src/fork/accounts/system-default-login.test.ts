// BAD-1732: the System default row's login, from a snapshot decoded as the phone decodes the host's,
// and the Accounts screen's hook that shows it.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import { forkDefaultSubtitle, forkSystemDefaultLogin } from './system-default-login'

function hostSnapshot(claude: Record<string, unknown>, claudeTarget?: Record<string, unknown>) {
  return decodeAccountsSnapshot({
    claude: {
      accounts: [{ id: 'acct-1', email: 'robin@example.test' }],
      activeAccountId: null,
      ...claude
    },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      ...(claudeTarget ? { claudeTarget } : {}),
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  })
}

const t = (_key: string, fallback: string) => fallback

it('names the login System default holds on the host', () => {
  const snapshot = hostSnapshot({ systemDefaultEmail: ' sam@example.test ' })
  expect(forkSystemDefaultLogin(snapshot, 'claude')).toBe('sam@example.test')
  expect(forkDefaultSubtitle(snapshot, 'claude', t)).toBe('sam@example.test')
})

it("names none for Codex, a WSL target, or a host that sends no login, and keeps upstream's line", () => {
  expect(forkSystemDefaultLogin(hostSnapshot({}), 'claude')).toBeUndefined()
  expect(forkDefaultSubtitle(hostSnapshot({}), 'claude', t)).toBe("Use the agent's own login")
  const named = hostSnapshot({ systemDefaultEmail: 'sam@example.test' })
  expect(forkSystemDefaultLogin(named, 'codex')).toBeUndefined()
  const wsl = hostSnapshot(
    { systemDefaultEmail: 'sam@example.test' },
    { runtime: 'wsl', wslDistro: 'Ubuntu' }
  )
  expect(forkSystemDefaultLogin(wsl, 'claude')).toBeUndefined()
})

it("the Accounts screen's System default row takes its subtitle from the hook", () => {
  const screen = readFileSync(
    new URL('../../accounts/MobileAccountsScreen.tsx', import.meta.url),
    'utf8'
  )
  expect(screen).toMatch(/subtitle=\{\[\s*forkDefaultSubtitle\(snapshot, provider, t\),/)
})
