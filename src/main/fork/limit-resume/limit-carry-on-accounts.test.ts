import { describe, expect, it } from 'vitest'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import { pickLimitSwitchTarget, readLimitSwitchSettings } from '../../../shared/fork/limit-carry-on'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { PooledLimitsSnapshot } from '../pooled-limits/pooled-limits-machine'
import { limitSwitchCandidates } from './limit-carry-on-accounts'

const NOW = 1_800_000_000_000

function limits(usedPercent: number, updatedAt = NOW - 60_000): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent, windowMinutes: 300, resetsAt: NOW + 3_600_000, resetDescription: null },
    weekly: null,
    updatedAt,
    error: null,
    status: 'ok'
  } as ProviderRateLimits
}

function account(id: string, tokenKind?: 'oauth-token' | 'api-key') {
  return {
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0,
    ...(tokenKind ? { tokenAuth: { kind: tokenKind, command: 'print-it' } } : {})
  }
}

// System default (Claude A) is the selected one and spent; B is a browser account with room.
const snapshot = {
  claude: {
    accounts: [account('b'), account('tok', 'oauth-token'), account('key', 'api-key')],
    activeAccountId: null,
    systemDefaultEmail: 'a@example.test'
  },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: limits(100),
    inactiveClaudeAccounts: [
      { accountId: 'b', rateLimits: limits(20) },
      { accountId: HOST_SYSTEM_DEFAULT_USAGE_IDS.claude, rateLimits: limits(100) }
    ]
  }
} as unknown as PooledLimitsSnapshot

describe('limit switch candidates from the accounts snapshot', () => {
  it('reads each account kind and what its usage shows', () => {
    const found = Object.fromEntries(
      limitSwitchCandidates(snapshot, NOW).map((c) => [String(c.accountId), [c.kind, c.usage]])
    )
    expect(found).toEqual({
      b: ['browser', 'room'],
      tok: ['token', 'unknown'],
      key: ['api-key', 'unknown'],
      null: ['browser', 'spent']
    })
  })

  it('picks the other browser account with room, and nothing else by default', () => {
    const candidates = limitSwitchCandidates(snapshot, NOW)
    const settings = readLimitSwitchSettings(null)
    expect(pickLimitSwitchTarget({ hit: null, candidates, settings, now: NOW })?.accountId).toBe(
      'b'
    )
    const spentB = candidates.map((c) =>
      c.accountId === 'b' ? { ...c, usage: 'spent' as const } : c
    )
    expect(pickLimitSwitchTarget({ hit: null, candidates: spentB, settings, now: NOW })).toBeNull()
  })

  it('does not trust a reading older than half an hour for room', () => {
    const stale = {
      ...snapshot,
      rateLimits: {
        ...snapshot.rateLimits,
        inactiveClaudeAccounts: [{ accountId: 'b', rateLimits: limits(20, NOW - 40 * 60_000) }]
      }
    } as unknown as PooledLimitsSnapshot
    const b = limitSwitchCandidates(stale, NOW).find((c) => c.accountId === 'b')
    expect(b?.usage).toBe('unknown')
  })
})

describe('accounts the owner paused (BAD-1585)', () => {
  it('marks a paused account and a System default holding its login, and picks neither', () => {
    const onB = {
      ...snapshot,
      claude: { ...snapshot.claude, systemDefaultEmail: 'B@example.test' }
    } as unknown as PooledLimitsSnapshot
    const candidates = limitSwitchCandidates(onB, NOW, { pausedAccounts: { claude: ['b'] } })
    expect(candidates.filter((c) => c.paused).map((c) => c.accountId)).toEqual(['b', null])
    const settings = readLimitSwitchSettings(null)
    expect(pickLimitSwitchTarget({ hit: 'tok', candidates, settings, now: NOW })).toBeNull()
  })
})
