// BAD-2081: Pause all, an agent guard and a draft over upstream's continue of limit-stopped chats once
// another account is picked, and of a chat at one model's limit once another model is picked
// (BAD-2316). The real controller, sweep and account holds, with the real switch in a
// temporary data folder; only the journal read and the send are stood in for.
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
  clearForkBoundaryCompactionTyped,
  setForkBoundaryCompactionTyped
} from '../../../fork/boundary-compaction/boundary-compaction-typed'
import {
  resetForkPauseAllCacheForTests,
  writeForkPauseAll
} from '../../../fork/pause-all/pause-all-state'
import { HOST_TEST_NOW as NOW } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  HOST_TEST_RESTING_OPTIONS_CREATED_LINKS,
  hostTestRestingOptionsRecord
} from '../host/testing/resting-codex-session.fork.test-fixture'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'

const HOUR = 60 * 60_000
const pick = { provider: 'codex', switchedAt: NOW, usable: () => true, current: () => true }

const setPauseAll = (engaged: boolean) => writeForkPauseAll(engaged, { by: 'cli' })

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'selected-holds-'))
  resetForkPauseAllCacheForTests()
  resetForkAgentGuardHoldsForTests()
})
afterEach(() => {
  clearForkBoundaryCompactionTyped()
  resetForkAgentGuardHoldsForTests()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  // The folder's name stays set: an empty one is this checkout's root, where a late write would land.
})

/** Chats an hour past their stop, two hours before their reset, whose provider has a new account. */
function limitedChats(
  ids: string[],
  beforeRun = async (): Promise<void> => {},
  picked: Partial<ReturnType<typeof hostTestRestingOptionsRecord>> = {}
) {
  const clock = { now: NOW }
  const continued: string[] = []
  const done = new Set<string>()
  const record = (id: string) => ({
    ...hostTestRestingOptionsRecord(id),
    providerHandleChain: HOST_TEST_RESTING_OPTIONS_CREATED_LINKS,
    ...picked
  })
  const controller: StructuredAgentSessionUsageLimitContinue =
    new StructuredAgentSessionUsageLimitContinue({
      sessions: new Map(),
      now: () => clock.now,
      agentBusy: (id) => done.has(id),
      hasLiveAgent: () => false,
      serialize: async (_id, run) => run(),
      publish: () => {},
      readLoadedCut: async () => null,
      readUsageLimitCandidates: async () => null,
      // The turn a continue starts replaces the cut in the chat's journal.
      readSavedCut: async (id) =>
        continued.includes(id)
          ? null
          : {
              turnItemId: id,
              fence: 1,
              chain: 0,
              resetsAt: NOW + 2 * HOUR,
              turnEndedAt: NOW - HOUR,
              launchAccount: {
                fence: 1,
                accountId: 'a',
                accountHome: { variable: 'CODEX_HOME' as const, path: '/homes/a' }
              }
            },
      host: {
        logger: { warn: () => {}, error: () => {} },
        launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/homes/b' }),
        usageLimitAutoContinue: {
          isEnabled: () => true,
          isWorkspaceAsleep: () => false,
          subscribe: () => () => {}
        },
        store: {
          hostId: 'local',
          getRecord: record,
          listVisibleSessionIds: () => ids,
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false,
          cancelUsageLimitContinue: async (id) => record(id),
          clearUsageLimitContinueCancel: async (id) => record(id)
        }
      },
      send: async ({ envelope: { sessionId: id }, beforeRun: check }) => {
        await beforeRun()
        await check?.()
        continued.push(id)
        done.add(id)
        controller.invalidateSavedCut(id)
        return {
          ok: true,
          replayed: false,
          fence: 1,
          cursor: { epoch: 'test', sequence: 1 },
          value: { clientMessageId: id, queued: { messageId: id, position: 1, state: 'waiting' } }
        }
      }
    })
  const passes = async (count: number) => {
    for (let pass = 0; pass < count; pass += 1) {
      clock.now += 10_000
      await controller.tick()
    }
  }
  return { controller, continued, passes, clock, idle: () => done.clear() }
}

it('continues the picked chats at once when nothing holds them', async () => {
  const { controller, continued } = limitedChats(['one', 'two'])
  await controller.selected.enqueue(pick)
  expect(continued.sort()).toEqual(['one', 'two'])
  controller.dispose()
})

it('continues no picked chat under Pause all, and each once after resume-all', async () => {
  await setPauseAll(true)
  const { controller, continued, passes, idle } = limitedChats(['one', 'two', 'three'])
  await controller.selected.enqueue(pick)
  await passes(4)
  expect(continued).toEqual([])
  await setPauseAll(false)
  await passes(4)
  idle()
  await passes(4)
  expect(continued.sort()).toEqual(['one', 'three', 'two'])
  controller.dispose()
})

it('sends nothing when Pause all is engaged between the pick and the message', async () => {
  let engage = true
  const { controller, continued, passes } = limitedChats(['one'], async () => {
    if (engage) {
      engage = false
      await setPauseAll(true)
    }
  })
  await controller.selected.enqueue(pick)
  await passes(2)
  expect(continued).toEqual([])
  await setPauseAll(false)
  await passes(2)
  expect(continued).toEqual(['one'])
  controller.dispose()
})

// Two sends go per pass, so a held chat that took one would keep the free chat waiting for good.
it('leaves chats an agent guard paused to their person, and lets the others go on', async () => {
  setForkAgentGuardHeld(['guarded', 'capped'])
  const { controller, continued, passes } = limitedChats(['guarded', 'capped', 'free'])
  await controller.selected.enqueue(pick)
  await setPauseAll(true)
  await setPauseAll(false)
  await passes(3)
  expect(continued).toEqual(['free'])
  setForkAgentGuardHeld(['capped'])
  await passes(2)
  expect(continued).toEqual(['free', 'guarded'])
  controller.dispose()
})

it('waits for a draft for 15 minutes after the pick, as it does after a reset', async () => {
  setForkBoundaryCompactionTyped(1, ['drafted'])
  const { controller, continued, passes, clock } = limitedChats(['drafted', 'free'])
  await controller.selected.enqueue(pick)
  await passes(3)
  expect(continued).toEqual(['free'])
  clock.now = NOW + 14 * 60_000
  await passes(1)
  expect(continued).toEqual(['free'])
  clock.now = NOW + 15 * 60_000
  await passes(1)
  expect(continued).toEqual(['free', 'drafted'])
  controller.dispose()
})

/** The same chats, moved by their person at `NOW` off the model whose limit stopped them. */
const modelPickedChats = (ids: string[], beforeRun?: () => Promise<void>) =>
  limitedChats(ids, beforeRun, {
    options: { model: 'model-b' },
    lastModelPick: {
      fromModel: 'model-a',
      toModel: 'model-b',
      changedBy: { at: NOW }
    }
  })

it('continues a chat on its picked model before the reset when nothing holds it (BAD-2316)', async () => {
  const { controller, continued, passes } = modelPickedChats(['one'])
  await passes(2)
  expect(continued).toEqual(['one'])
  controller.dispose()
})

it('continues no chat on a picked model under Pause all, and once after resume-all (BAD-2316)', async () => {
  await setPauseAll(true)
  const { controller, continued, passes, idle } = modelPickedChats(['one'])
  await passes(4)
  expect(continued).toEqual([])
  await setPauseAll(false)
  await passes(2)
  idle()
  await passes(4)
  expect(continued).toEqual(['one'])
  controller.dispose()
})

it('sends nothing on a picked model when Pause all is engaged just before the message (BAD-2316)', async () => {
  let engage = true
  const { controller, continued, passes } = modelPickedChats(['one'], async () => {
    if (engage) {
      engage = false
      await setPauseAll(true)
    }
  })
  await passes(3)
  expect(engage).toBe(false)
  expect(continued).toEqual([])
  controller.dispose()
})

it("keeps an agent guard's pause and a draft over a picked model (BAD-2316)", async () => {
  setForkAgentGuardHeld(['guarded'])
  setForkBoundaryCompactionTyped(1, ['drafted'])
  const { controller, continued, passes, clock } = modelPickedChats(['guarded', 'drafted', 'free'])
  await passes(3)
  expect(continued).toEqual(['free'])
  clock.now = NOW + 15 * 60_000
  await passes(1)
  expect(continued).toEqual(['free', 'drafted'])
  setForkAgentGuardHeld([])
  await passes(1)
  expect(continued).toEqual(['free', 'drafted', 'guarded'])
  controller.dispose()
})
