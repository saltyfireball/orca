// Fork (BAD-2021): a refused automatic continue backs off and the chat is told when it tries again.
import { describe, expect, it } from 'vitest'
import {
  resolveUsageLimitReadState,
  runUsageLimitContinueSweep
} from './structured-agent-session-usage-limit-sweep'
import { usageLimitCutContinuable } from './structured-agent-session-usage-limit-disposition'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type {
  UsageLimitRestart,
  UsageLimitTrackedAttempt
} from './structured-agent-session-usage-limit-send'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

const RESET_AT = 1_800_000_000_000
const MINUTE = 60_000
const ID = 'chat-1'

function rig(accept: () => boolean) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the fields usage-limit recovery reads.
  const record = {
    sessionId: ID,
    provider: 'claude',
    location: { kind: 'local', workspaceId: 'w1', executionHostId: 'local' }
  } as unknown as AgentSessionRecord
  const cut: HostUsageLimitCut = {
    turnItemId: 'turn-1',
    resetsAt: RESET_AT,
    turnEndedAt: RESET_AT - MINUTE,
    chain: 0,
    fence: 1
  }
  let now = RESET_AT + 1000
  const sends: number[] = []
  const deps: UsageLimitContinueDeps = {
    sessions: new Map(),
    readLoadedCut: async () => cut,
    readSavedCut: async () => cut,
    host: {
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: undefined,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isAccountSwitchingEnabled: () => false,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false
      },
      store: {
        hostId: 'local',
        listVisibleSessionIds: () => [ID],
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        getRecord: () => record,
        cancelUsageLimitContinue: async () => record,
        clearUsageLimitContinueCancel: async () => record
      }
    },
    serialize: async (_id, run) => run(),
    send: async () => {
      sends.push(now)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only ok and refusal.details.
      return (
        accept() ? { ok: true } : { ok: false, refusal: { details: { reason: 'busy' } } }
      ) as Awaited<ReturnType<UsageLimitContinueDeps['send']>>
    },
    publish: () => {},
    now: () => now
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the cold-cut reads the sweep uses.
  const cold = {
    has: () => true,
    read: async () => cut,
    readForSweep: async () => cut
  } as unknown as UsageLimitColdCuts
  const binding = { runtimeFence: 1, launchFence: 1 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements the account-hold methods the sweep and send use; ready keeps the sweep's retryAt.
  const holds = {
    beginPass: () => {},
    attribute: async () => {},
    attributionBinding: () => binding,
    bindingHolds: () => true,
    withSwitchReset: (_id: string, c: HostUsageLimitCut) => c,
    schedulable: () => true,
    readsSpent: () => false,
    movesAccount: () => false,
    askForRelaunchRoom: () => {},
    moveBlocked: async () => false,
    isSwitchedMove: () => false,
    verdict: (_id: string, c: HostUsageLimitCut & { resetsAt: number }) => ({
      resetsAt: c.resetsAt,
      unknownReset: false,
      awaitingRoom: false
    }),
    readiness: (_id: string, c: { resetsAt: number }, at: number, sweep?: { retryAt: number }) =>
      at >= c.resetsAt && at >= (sweep?.retryAt ?? 0) ? 'ready' : 'reading_spent'
  } as unknown as UsageLimitAccountHolds
  const attempts = new Map<string, UsageLimitTrackedAttempt>()
  const restarts = new Map<string, UsageLimitRestart>()
  const eligible = (
    id: string,
    c: HostUsageLimitCut
  ): c is HostUsageLimitCut & {
    resetsAt: number
    turnEndedAt: number
  } => usageLimitCutContinuable(deps.host, id, c) && c.resetsAt !== undefined
  const pass = () =>
    runUsageLimitContinueSweep({
      deps,
      holds,
      cold,
      attempts,
      restarts,
      candidates: [ID],
      activeCut: (_id, read) => read,
      noteLimitedCut: () => {},
      continuable: (id, c) => usageLimitCutContinuable(deps.host, id, c),
      eligible,
      publishScheduled: async () => {}
    })
  const published = () =>
    resolveUsageLimitReadState({ deps, holds, attempts, id: ID, active: cut, eligible })
  /** Sweeps every 10 s up to `until`, as the host's background pass does. */
  const runUntil = async (until: number) => {
    while (now < until) {
      now += 10_000
      await pass()
    }
  }
  return { pass, published, runUntil, sends, setNow: (at: number) => (now = at) }
}

describe('refused usage-limit continue retries', () => {
  it('backs off 1, 2, 4 and 8 minutes, publishes each next try, then gives up', async () => {
    const r = rig(() => false)
    await r.pass()
    expect(r.sends).toEqual([RESET_AT + 1000])
    const first = r.sends[0]
    expect(r.published()).toMatchObject({ state: 'scheduled', retryAt: first + MINUTE })

    await r.runUntil(first + 30 * MINUTE)
    expect(r.sends.map((at) => at - first)).toEqual([
      0,
      MINUTE,
      3 * MINUTE,
      7 * MINUTE,
      15 * MINUTE
    ])
    const read = r.published()
    expect(read?.state).toBe('failed')
    expect(read?.retryAt).toBeUndefined()
  })

  it('names the retry only while it is ahead and nothing later holds the chat', async () => {
    const r = rig(() => false)
    await r.pass()
    const first = r.sends[0]
    await r.runUntil(first + MINUTE)
    expect(r.sends).toHaveLength(2)
    expect(r.published()?.retryAt).toBe(first + 3 * MINUTE)
    r.setNow(first + 3 * MINUTE)
    expect(r.published()?.retryAt).toBeUndefined()
  })

  it('publishes no retry for an accepted continue', async () => {
    const r = rig(() => true)
    await r.pass()
    expect(r.sends).toHaveLength(1)
    expect(r.published()?.retryAt).toBeUndefined()
  })
})
