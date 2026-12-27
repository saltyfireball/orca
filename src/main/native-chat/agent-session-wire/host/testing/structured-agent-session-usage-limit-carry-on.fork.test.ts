// Fork tests (BAD-1059, limit carry-on): the real stock sweep hands each chat's cut to the carry-on
// service, which moves a limited chat to an account with room (never a token or key account by
// default), tells the coordinator, and wakes a chat that mail waits behind. A limit that names no
// reset is continued after the backoff, and a send to a limited chat is delivered. BAD-1585: an
// account the owner paused is never a target, read from the real accounts snapshot and settings.
import { afterEach, describe, expect, it } from 'vitest'
import { setForkLimitCutObserver } from '../../../../fork/limit-resume/limit-resume-native'
import { limitSwitchCandidates } from '../../../../fork/limit-resume/limit-carry-on-accounts'
import type { PooledLimitsSnapshot } from '../../../../fork/pooled-limits/pooled-limits-machine'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { LimitCarryOn, type LimitCarryOnPorts } from '../../../../fork/limit-resume/limit-carry-on'
import {
  readLimitSwitchSettings,
  type LimitSwitchCandidate
} from '../../../../../shared/fork/limit-carry-on'
import { RestartContinuationSupersededError } from '../../recovery/structured-agent-session-restart-continuation'
import { recordingStructuredAgentSessionLogger } from './structured-agent-session-logger.test-fixture'
import { StructuredAgentSessionUsageLimitContinue } from '../../recovery/structured-agent-session-usage-limit-continue'
import { HOST_TEST_NOW } from './structured-agent-session-host-test-data.test-fixture'
import { hostTestRestingOptionsRecord } from './resting-codex-session.fork.test-fixture'

afterEach(() => {
  setForkLimitCutObserver(null)
})

const RESET = HOST_TEST_NOW + 3 * 3_600_000
let clock = HOST_TEST_NOW
// The carry-on service's handling of each cut the sweep reports.
const observed: Promise<void>[] = []

type Cut = { turnItemId: string; resetsAt?: number; turnEndedAt: number; chain: number }

function sweepOver(cut: Cut | null, sent: string[], now = HOST_TEST_NOW) {
  return new StructuredAgentSessionUsageLimitContinue({
    host: {
      logger: recordingStructuredAgentSessionLogger().logger,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      },
      store: {
        hostId: 'local',
        listVisibleSessionIds: () => [],
        isSessionTabVisible: () => false,
        listBackgroundSessionIds: () => ['worker'],
        isSessionInBackground: () => true,
        cancelUsageLimitContinue: async (id) => hostTestRestingOptionsRecord(id),
        clearUsageLimitContinueCancel: async (id) => hostTestRestingOptionsRecord(id),
        getRecord: (id) => hostTestRestingOptionsRecord(id)
      }
    },
    sessions: new Map([['worker', {}]]),
    readSavedCut: async () => null,
    readLoadedCut: async () => cut,
    serialize: (_id, run) => run(),
    send: async (params) => {
      params.beforeRun?.()
      sent.push(params.envelope.sessionId)
      throw new RestartContinuationSupersededError()
    },
    publish: () => {},
    now: () => now
  })
}

function accounts(overrides: Partial<Record<string, Partial<LimitSwitchCandidate>>> = {}) {
  const base: LimitSwitchCandidate[] = [
    { accountId: null, label: 'Claude A', kind: 'browser', usage: 'spent' },
    { accountId: 'b', label: 'Claude B', kind: 'browser', usage: 'room' },
    { accountId: 'tok', label: 'Token C', kind: 'token', usage: 'unknown' },
    { accountId: 'key', label: 'API key', kind: 'api-key', usage: 'unknown' }
  ]
  return base.map((candidate) => ({ ...candidate, ...overrides[String(candidate.accountId)] }))
}

function carryOn(
  over: Partial<Omit<LimitCarryOnPorts, 'settings'>> & {
    settings?: Parameters<typeof readLimitSwitchSettings>[0]
  } = {}
) {
  const moves: (string | null)[] = []
  const told: string[] = []
  const woke: string[] = []
  const { settings, ...ports } = over
  const service = new LimitCarryOn({
    now: () => clock,
    settings: () => readLimitSwitchSettings(settings),
    isClaude: () => true,
    hitAccount: () => null,
    candidates: async () => accounts(),
    accountLabel: (id) => (id === null ? 'Claude A' : String(id)),
    move: async (_id, accountId) => {
      moves.push(accountId)
      return true
    },
    heldMail: async () => false,
    stockContinues: async () => true,
    continueNow: async (id) => {
      woke.push(id)
      return true
    },
    resume: () => ({ enabled: true, backoffMinutes: 30, maxTries: 3 }),
    tell: (_id, text) => told.push(text),
    chatName: () => 'Worker one',
    ...ports
  })
  setForkLimitCutObserver((id, cut) => void observed.push(service.observe(id, cut)))
  return { moves, told, woke, service }
}

const tick = async (cut: Cut | null, sent: string[] = [], now = HOST_TEST_NOW) => {
  clock = now
  await sweepOver(cut, sent, now).tick()
  await Promise.all(observed.splice(0))
}

const limited: Cut = {
  turnItemId: 'turn-1',
  resetsAt: RESET,
  turnEndedAt: HOST_TEST_NOW - 1_000,
  chain: 0
}

function usage(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent, windowMinutes: 300, resetsAt: RESET, resetDescription: null },
    weekly: null,
    updatedAt: HOST_TEST_NOW - 60_000,
    error: null,
    status: 'ok'
  } as ProviderRateLimits
}

const signIn = (id: string) => ({
  id,
  email: `${id}@example.test`,
  displayName: `Claude ${id.toUpperCase()}`,
  authMethod: 'subscription-oauth',
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})

// A runs the chat and is at its limit; B has room and the owner paused it; C is at its limit too.
const pausedSnapshot = {
  claude: { accounts: [signIn('a'), signIn('b'), signIn('c')], activeAccountId: 'a' },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: usage(100),
    inactiveClaudeAccounts: [
      { accountId: 'b', rateLimits: usage(10) },
      { accountId: 'c', rateLimits: usage(100) }
    ]
  }
} as unknown as PooledLimitsSnapshot

describe('a turn that ends on a usage limit', () => {
  it('never moves to an account the owner paused, and says the others are paused', async () => {
    const paused = { pausedAccounts: { claude: ['b'] } }
    const { moves, told } = carryOn({
      hitAccount: () => 'a',
      accountLabel: (id) => `Claude ${String(id).toUpperCase()}`,
      candidates: async () => limitSwitchCandidates(pausedSnapshot, HOST_TEST_NOW, paused)
    })
    await tick(limited)
    expect(moves).toEqual([])
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('paused (Claude B)')
    expect(told[0]).toContain('waits for its own reset')

    const open = carryOn({
      hitAccount: () => 'a',
      candidates: async () => limitSwitchCandidates(pausedSnapshot, HOST_TEST_NOW, {})
    })
    await tick({ ...limited, turnItemId: 'turn-2' })
    expect(open.moves).toEqual(['b'])
  })

  it('moves to the other browser account with room and tells the coordinator, once', async () => {
    const { moves, told } = carryOn()
    await tick(limited)
    await tick(limited)
    expect(moves).toEqual(['b'])
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('Claude A')
    expect(told[0]).toContain('Claude B')
    expect(told[0]).toContain('continues it now')
  })

  it('never moves to a token or key account by default, even when no browser account has room', async () => {
    const { moves, told } = carryOn({
      candidates: async () => accounts({ b: { usage: 'spent' } })
    })
    await tick(limited)
    expect(moves).toEqual([])
    expect(told).toEqual([])
  })

  it('moves to a token account only when allowed, and to a key only when allowed', async () => {
    const spentB = async () => accounts({ b: { usage: 'spent' } })
    const token = carryOn({
      candidates: spentB,
      settings: { forkLimitSwitchToTokenAccounts: true }
    })
    await tick(limited)
    expect(token.moves).toEqual(['tok'])
    const key = carryOn({
      candidates: async () => accounts({ b: { usage: 'spent' }, tok: { usage: 'spent' } }),
      settings: { forkLimitSwitchToApiKeys: true }
    })
    await tick({ ...limited, turnItemId: 'turn-2' })
    expect(key.moves).toEqual(['key'])
  })

  it('does not move when the setting is off, and waits for the reset instead', async () => {
    const { moves } = carryOn({ settings: { forkLimitSwitchAccount: 'off' } })
    const sent: string[] = []
    await tick(limited, sent)
    expect(moves).toEqual([])
    expect(sent).toEqual([])
    await tick(limited, sent, RESET + 20_000)
    expect(sent).toEqual(['worker'])
  })

  it('is told when it resumed, once the cut is gone', async () => {
    const { told } = carryOn({ candidates: async () => [] })
    await tick(limited)
    expect(told).toEqual([])
    await tick(null)
    await tick(null)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('working again')
  })
})

describe('a limit that names no reset', () => {
  const unnamed: Cut = { turnItemId: 'turn-n', turnEndedAt: HOST_TEST_NOW - 1_000, chain: 0 }
  const after = (minutes: number) => HOST_TEST_NOW - 1_000 + minutes * 60_000

  it('is continued after the backoff, then after twice that, and stops at the tries', async () => {
    const { woke } = carryOn({ stockContinues: async () => false })
    await tick(unnamed)
    expect(woke).toEqual([])
    await tick(unnamed, [], after(31))
    expect(woke).toEqual(['worker'])
    // The resume failed on the limit again: a new cut, which waits twice as long.
    const again = { ...unnamed, turnItemId: 'turn-n2', turnEndedAt: after(31) }
    await tick(again, [], after(31 + 31))
    expect(woke).toHaveLength(1)
    await tick(again, [], after(31 + 61))
    expect(woke).toHaveLength(2)
  })

  it('waits for a person when limit resume is off', async () => {
    const { woke } = carryOn({
      stockContinues: async () => false,
      resume: () => ({ enabled: false, backoffMinutes: 30, maxTries: 3 })
    })
    await tick(unnamed, [], after(600))
    expect(woke).toEqual([])
  })

  it('leaves a chat the stock continue will send to the stock continue', async () => {
    const { woke } = carryOn({ stockContinues: async () => true })
    await tick(unnamed, [], after(600))
    expect(woke).toEqual([])
  })
})

describe('mail sent to a limited chat', () => {
  it('wakes it once the limit has lifted when the stock continue will not', async () => {
    const { woke } = carryOn({ heldMail: async () => true, stockContinues: async () => false })
    const lifted = { ...limited, resetsAt: HOST_TEST_NOW - 5_000 }
    await tick(lifted)
    await tick(lifted)
    expect(woke).toEqual(['worker'])
  })

  it('leaves it to the stock continue when that will send, and waits for the reset', async () => {
    const { woke } = carryOn({ heldMail: async () => true, stockContinues: async () => true })
    await tick({ ...limited, resetsAt: HOST_TEST_NOW - 5_000 })
    await tick(limited)
    expect(woke).toEqual([])
  })
})
