// BAD-1060: an idle browser account whose access token lapsed is renewed through its own CLI, then
// read again. The real fetch and the real inactive read run; the credential store and the usage
// endpoint are stubbed, and the renewal is the only injected step.
import { afterEach, describe, expect, it, vi } from 'vitest'

const creds = vi.hoisted(() => ({ token: 'old-token' }))
vi.mock('electron', () => ({ app: { getPath: () => '/unused-test-path' } }))
vi.mock('../../rate-limits/providers/claude/claude-oauth-credentials', () => ({
  readClaudeOAuthCredentials: async () => ({
    token: creds.token,
    source: 'credentials-file',
    hasRefreshableCredentials: true,
    accessTokenExpiresAt: 1
  }),
  resolveClaudeOAuthCredentialReadOptions: () => undefined
}))

import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { setMainHttpClient } from '../../network/http-client'
import type { ClaudeRejectedToken } from '../../rate-limits/providers/claude/claude-usage-fetch-options'
import { fetchInactiveClaudeAccountUsageRenewing } from './claude-login-renewal'

function installRouter(provenance: string, tokenUsage?: Record<string, unknown>): void {
  installClaudeProfileRouter({
    accountUsagePreparation: (id: string) => ({
      configDir: `/profiles/${id}/home`,
      envPatch: {},
      provenance,
      ...(tokenUsage ? { tokenUsage } : {})
    }),
    // Upstream 1.4.304's System default read asks whether a managed login was copied into it.
    copiedLoginIntoSystemDefaultAsync: async () => false
  } as unknown as ClaudeProfileRouter)
}

function stubUsageEndpoint(): void {
  setMainHttpClient({
    fetch: async (_url, init) => {
      const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization)
      return auth === 'Bearer new-token'
        ? Response.json({
            five_hour: { utilization: 31, resets_at: null },
            seven_day: { utilization: 12, resets_at: null }
          })
        : Response.json({ error: { message: 'expired' } }, { status: 401 })
    },
    proxySession: () => null
  })
}

afterEach(() => {
  installClaudeProfileRouter(undefined)
  setMainHttpClient(null)
  creds.token = 'old-token'
})

describe('lapsed browser account usage', () => {
  it('renews the login through its own folder once, then shows its own 5-hour and weekly numbers', async () => {
    installRouter('profile:a1')
    stubUsageEndpoint()
    const renewed: string[] = []
    const rejected = new Map<string, ClaudeRejectedToken>()
    const renew = async (home: string) => {
      renewed.push(home)
      creds.token = 'new-token'
    }
    const read = () =>
      fetchInactiveClaudeAccountUsageRenewing(
        { id: 'a1', managedAuthRuntime: 'host' },
        { rejectedTokensByHome: rejected },
        { renew, now: () => 1_000 }
      )
    const usage = await read()
    expect(renewed).toEqual(['/profiles/a1/home'])
    expect(usage.status).toBe('ok')
    expect([usage.session?.usedPercent, usage.weekly?.usedPercent]).toEqual([31, 12])
  })

  it('tries a failing renewal at most hourly and then says it updates when Claude runs', async () => {
    installRouter('profile:a2')
    stubUsageEndpoint()
    let attempts = 0
    let clock = 5_000
    const renew = async () => {
      attempts += 1
      throw new Error('cli missing')
    }
    const read = () =>
      fetchInactiveClaudeAccountUsageRenewing(
        { id: 'a2', managedAuthRuntime: 'host' },
        {},
        { renew, now: () => clock }
      )
    expect((await read()).usageMetadata?.failureKind).toBe('stale-token')
    clock += 60_000
    await read()
    expect(attempts).toBe(1)
    clock += 61 * 60_000
    await read()
    expect(attempts).toBe(2)
  })

  it('never renews a token account or a login that is System default', async () => {
    stubUsageEndpoint()
    const renew = vi.fn(async () => {})
    installRouter('profile:t1', { accountId: 't1', kind: 'oauth-token' })
    await fetchInactiveClaudeAccountUsageRenewing(
      { id: 't1', managedAuthRuntime: 'host' },
      {},
      { renew }
    )
    installRouter('system')
    await fetchInactiveClaudeAccountUsageRenewing(
      { id: 's1', managedAuthRuntime: 'host' },
      {},
      { renew }
    )
    expect(renew).not.toHaveBeenCalled()
  })
})
