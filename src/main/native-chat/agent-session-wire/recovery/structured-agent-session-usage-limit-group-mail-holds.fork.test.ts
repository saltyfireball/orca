// BAD-2074: Pause all and an agent guard over the queued mail of a limited bot group member, which
// upstream releases 10 minutes past the reset whatever kept the continue from coming. The real sweep
// and mail hold (`start`) with the real switch in a temporary data folder; the journal, the store and
// the chat's queue are in memory.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData, onWillQuit: () => {} }),
  hasAppEnvironment: () => paths.userData !== ''
}))

import {
  resetForkAgentGuardHoldsForTests,
  setForkAgentGuardHeld
} from '../../../fork/agent-guards/agent-guards-holds'
import {
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from '../../../fork/pause-all/pause-all-state'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { start } from './structured-agent-session-host-background'

const NOW = 1_800_000_000_000
const RESET = NOW + 60_000
const MINUTE = 60_000
const MEMBER = 'bot-group-member-made-up'

const setPauseAll = (engaged: boolean) => writeForkPauseAll(engaged, { by: 'cli' })

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'group-mail-holds-'))
  resetForkPauseAllCacheForTests()
  resetForkAgentGuardHoldsForTests()
})
afterEach(() => {
  vi.useRealTimers()
  resetForkAgentGuardHoldsForTests()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})

/** One limited room member with one waiting message. Its continue is on and never comes (its
 *  workspace is asleep), so only the group's 10 minute limit can release the mail. `resetless`: a
 *  limit that names no reset, whose mail upstream v1.4.326 lets try by itself. */
function limitedMember({ resetless = false } = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
  const wakes: string[] = []
  let waiting = 1
  type Release = { turnItemId: string; current: () => boolean }
  const queuedMessages: {
    mailRelease?: Release
    readonly releasedMailTurn: string | undefined
    waitingCount: () => number
  } = {
    get releasedMailTurn() {
      return this.mailRelease?.current() ? this.mailRelease.turnItemId : undefined
    },
    waitingCount: () => waiting
  }
  const session = { child: null, journal: { queuedMessages } }
  const sessions = new Map<string, typeof session>()
  const cut = {
    turnItemId: 'turn-1',
    ...(resetless ? {} : { resetsAt: RESET }),
    turnEndedAt: NOW - 1000,
    chain: 0,
    fence: 1
  }
  const record = {
    sessionId: MEMBER,
    provider: 'codex',
    location: { kind: 'local', workspaceId: 'w', executionHostId: 'local', wslDistro: null },
    lease: { runtimeFence: 1 },
    providerHandleChain: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collaborators the sweep and mail hold read.
  const context = {
    deps: {
      journalDatabase: {
        readOnly: false,
        isSessionActive: () => false,
        onSessionCommit: () => () => {},
        ensureSessionEpoch: async () => 'epoch-1',
        readers: {
          database: async ({ kind }: { kind: string }) => ({ kind, sessionIds: [MEMBER] }),
          point: async ({ operation: { kind } }: { operation: { kind: string } }) =>
            kind === 'metadata' ? { kind, queueWaitingCount: waiting } : { kind, cut }
        }
      },
      store: {
        hostId: 'local',
        hasUnreconciledLease: () => false,
        onRecordsChanged: () => () => {},
        listVisibleSessionIds: () => [],
        listBackgroundSessionIds: () => [MEMBER],
        isSessionTabVisible: () => false,
        isSessionInBackground: () => true,
        getRecord: () => record,
        getConversation: () => null
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => !resetless,
        subscribe: () => () => {}
      },
      logger: { warn: () => {}, error: () => {} }
    },
    sessions,
    serialize: async (_id: string, run: () => Promise<unknown>) => run(),
    now: () => Date.now(),
    childWorkOpen: () => false
  } as unknown as StructuredAgentSessionMutationContext
  const host = {
    conversation: async (id: string) => {
      sessions.set(id, session)
      return session
    },
    send: async () => {
      throw new Error('the member continued')
    },
    // The queue sends its message only while the release still stands.
    queued: {
      refresh: (id: string) => {
        if (queuedMessages.releasedMailTurn) {
          wakes.push(id)
          waiting = 0
        }
      }
    }
  }
  const limit = start(
    context,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host calls a mail release makes.
    host as unknown as Parameters<typeof start>[1],
    {
      clientDelivery: {
        publishStatus: () => {},
        readUsageLimitCut: async () => cut,
        reobserveTurnEnd: async () => {}
      },
      conversationDelivery: { hasPendingWake: () => false },
      runtimeState: { hasDeliveryWork: () => false, hasDirectActivity: () => false }
    }
  )
  const passesAt = async (at: number, count = 4) => {
    for (let pass = 0; pass < count; pass += 1) {
      vi.setSystemTime(at + pass * 10_000)
      await limit.tick()
    }
  }
  return { limit, wakes, passesAt }
}

it('releases the mail once, 10 minutes past the reset, when nothing holds the member', async () => {
  const { limit, wakes, passesAt } = limitedMember()
  await passesAt(NOW)
  await passesAt(RESET + 9 * MINUTE)
  expect(wakes).toEqual([])
  await passesAt(RESET + 11 * MINUTE)
  expect(wakes).toEqual([MEMBER])
  limit.dispose()
})

it('keeps the mail waiting under Pause all, and releases it once after resume-all', async () => {
  await setPauseAll(true)
  const { limit, wakes, passesAt } = limitedMember()
  await passesAt(NOW)
  await passesAt(RESET + 11 * MINUTE)
  await passesAt(RESET + 60 * MINUTE)
  expect(wakes).toEqual([])
  await setPauseAll(false)
  await passesAt(RESET + 61 * MINUTE)
  await passesAt(RESET + 70 * MINUTE)
  expect(wakes).toEqual([MEMBER])
  limit.dispose()
})

it('keeps the mail of a member an agent guard paused until a person resumes it', async () => {
  setForkAgentGuardHeld([MEMBER])
  const { limit, wakes, passesAt } = limitedMember()
  await passesAt(RESET + 11 * MINUTE)
  expect(wakes).toEqual([])
  setForkAgentGuardHeld([])
  await passesAt(RESET + 12 * MINUTE)
  expect(wakes).toEqual([MEMBER])
  limit.dispose()
})

it('keeps the mail behind a limit that names no reset under Pause all and an agent guard', async () => {
  const free = limitedMember({ resetless: true })
  await free.passesAt(NOW + 11 * MINUTE)
  expect(free.wakes).toEqual([MEMBER])
  free.limit.dispose()

  await setPauseAll(true)
  const { limit, wakes, passesAt } = limitedMember({ resetless: true })
  await passesAt(NOW + 11 * MINUTE)
  await passesAt(NOW + 3_000 * MINUTE)
  expect(wakes).toEqual([])
  setForkAgentGuardHeld([MEMBER])
  await setPauseAll(false)
  await passesAt(NOW + 3_010 * MINUTE)
  expect(wakes).toEqual([])
  setForkAgentGuardHeld([])
  await passesAt(NOW + 3_020 * MINUTE)
  expect(wakes).toEqual([MEMBER])
  limit.dispose()
})
