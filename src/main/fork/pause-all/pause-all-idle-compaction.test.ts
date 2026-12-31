// BAD-1546: upstream's idle compaction under Pause all. The real timer
// (startStructuredAgentSessionIdleCompaction) over a host and chat context in memory, with the real
// switch file in a temporary data folder: engaged, a due compaction sends no compact (so no agent is
// started) and logs one line; released, the next idle period compacts as upstream does.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({
    getPath: () => paths.userData,
    getAppPath: () => paths.userData,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }),
  hasAppEnvironment: () => paths.userData !== ''
}))
// The chat's open work: none, so the chat reads idle.
vi.mock(
  '../../native-chat/agent-session-wire/delivery/structured-agent-session-outgrown-retirement',
  () => ({
    retainedStructuredAgentSessionWork: () => ({ currentWork: async () => null })
  })
)
vi.mock(
  '../../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep',
  () => ({
    structuredAgentSessionChildHasOpenWork: () => false
  })
)

import { startStructuredAgentSessionIdleCompaction } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-idle-compaction'
import type { StructuredAgentSessionMutationContext } from '../../native-chat/agent-session-wire/operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'

const SESSION = 'chat-long-1'
const HOUR = 60 * 60_000
let now = Date.UTC(2026, 11, 1)
let turnId = 'turn-1'
let emit: (event: unknown) => void = () => {}
const warn = vi.fn()
const conversationCommand = vi.fn(async () => ({
  ok: true,
  value: { state: 'running' }
}))

function start() {
  const context = {
    now: () => now,
    readStatusSummary: () => undefined,
    deps: {
      idleCompaction: { enabled: () => true },
      adapter: {
        promptCacheClock: () => ({ requestedAt: now, ttlMs: HOUR, contextTokens: 250_000 })
      },
      logger: { warn, error: vi.fn() },
      store: {
        getRecord: () => ({
          provider: 'claude',
          options: {},
          providerHandleChain: [],
          location: { workspaceId: 'ws-1', executionHostId: 'local' }
        }),
        getConversation: () => ({ currentFence: 3 }),
        isSessionExplicitlyClosed: () => false
      }
    },
    // A live agent: nothing to release after the compaction.
    sessions: new Map([[SESSION, { child: {} }]]),
    conversation: async () => ({
      journal: {
        reads: {
          newestTurn: async () => ({
            turnId,
            state: 'completed',
            contextUsage: { used: { kind: 'report', autoCompactAtTokens: 300_000 } }
          }),
          pendingSubmissions: async () => [],
          usageLimitCut: async () => null
        },
        queuedMessages: { list: async () => [] }
      }
    })
  }
  const host = {
    subscribeTurnCompletions: (listener: { emit: (event: unknown) => void }) => {
      emit = listener.emit
      return () => {}
    },
    conversationCommand,
    releaseIdleSession: async () => {}
  }
  return startStructuredAgentSessionIdleCompaction(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the timer reads only the fields above.
    () => context as unknown as StructuredAgentSessionMutationContext,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the timer calls only these three.
    host as unknown as StructuredAgentSessionHost
  )
}

/** A turn ends; 54 minutes later (90% of the hour) the timer fires. */
async function idleFor54Minutes(): Promise<void> {
  emit({
    type: 'completion',
    completion: { sessionId: SESSION, turnId, outcome: 'success', awaitingUser: false }
  })
  now += HOUR * 0.9
  await vi.advanceTimersByTimeAsync(HOUR * 0.9)
}

let compaction: { dispose: () => void }

beforeEach(() => {
  vi.useFakeTimers()
  paths.userData = mkdtempSync(join(tmpdir(), 'orca-idle-compaction-'))
  resetForkPauseAllCacheForTests()
  conversationCommand.mockClear()
  warn.mockClear()
  turnId = 'turn-1'
  compaction = start()
})

afterEach(() => {
  compaction.dispose()
  vi.useRealTimers()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  paths.userData = ''
})

it('compacts a long idle chat when nothing is paused, as upstream does', async () => {
  await idleFor54Minutes()
  expect(conversationCommand).toHaveBeenCalledTimes(1)
})

it('sends no compact under Pause all, logs it for the chat, and compacts the next idle period after release', async () => {
  await writeForkPauseAll(true, { by: 'test' })
  await idleFor54Minutes()
  expect(conversationCommand).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith(
    expect.stringMatching(/^idle compaction skipped under Pause all: /),
    expect.objectContaining({ scope: 'idle-compaction', sessionId: SESSION })
  )

  await writeForkPauseAll(false, { by: 'test' })
  turnId = 'turn-2'
  await idleFor54Minutes()
  expect(conversationCommand).toHaveBeenCalledTimes(1)
})
