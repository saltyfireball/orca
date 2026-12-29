// BAD-2215: Pause all holds a goal Codex runs by itself. The real switch, chat host and Codex
// adapter over a stand-in app-server that does what Codex 0.169.1 does: while its goal is active it
// opens the next turn as soon as one ends, a paused goal opens none, a goal set active opens one,
// and an interrupted turn leaves the goal active with no further turn.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))
vi.mock('#shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getPath: () => paths.userData, getVersion: () => '1.0.0' }),
  hasAppEnvironment: () => paths.userData !== ''
}))
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readChatJournalTail } from '../chat-journal-tail'
import {
  CODEX_TEST_THREAD,
  openCodexTestChat,
  type CodexTestChat
} from '../mcp-down/mcp-down-codex-chat.test-fixture'
import {
  forkPauseAllGoalsSettled,
  installForkPauseAllGoalHold,
  resetForkPauseAllGoalHoldForTests
} from './pause-all-goal-hold'
import { resetForkPauseAllCacheForTests, writeForkPauseAll } from './pause-all-state'

let chat: CodexTestChat
let goal: string | null
let turn: string | null
let turnsOpened: number

function openTurn(): void {
  turnsOpened += 1
  turn = `turn-${randomUUID()}`
  chat.notify('turn/started', {
    threadId: CODEX_TEST_THREAD,
    turn: { id: turn, status: 'inProgress' }
  })
}

function endTurn(status: 'completed' | 'interrupted'): void {
  chat.notify('turn/completed', {
    threadId: CODEX_TEST_THREAD,
    turn: { id: turn, status, items: [] }
  })
  turn = null
  if (goal === 'active' && status === 'completed') {
    openTurn()
  }
}

function answer(method: string, params: Record<string, unknown>): unknown {
  if (method === 'thread/goal/get') {
    return { goal: goal && { status: goal } }
  }
  if (method !== 'thread/goal/set') {
    return undefined
  }
  goal = String(params.status)
  chat.notify('thread/goal/updated', {
    threadId: CODEX_TEST_THREAD,
    goal: {
      threadId: CODEX_TEST_THREAD,
      objective: 'finish',
      status: goal,
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 1,
      updatedAt: 1
    }
  })
  if (goal === 'active' && turn === null) {
    openTurn()
  }
  return { goal: { status: goal } }
}

const changeGoal = (change: AgentSessionThreadGoalChange) =>
  chat.host.mutations.changeThreadGoal(
    { callerKey: 'desktop:goal-test' },
    {
      envelope: {
        sessionId: chat.sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(() => randomUUID()),
        expectedRuntimeFence:
          chat.host.deps.store.getRecord(chat.sessionId)?.lease.runtimeFence ?? 0,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.threadGoal',
          sessionId: chat.sessionId,
          fields: { change }
        })
      },
      change
    }
  )

const pauseAll = (engaged: boolean) => writeForkPauseAll(engaged, { by: 'test' })

const chatText = async (): Promise<string> =>
  JSON.stringify((await readChatJournalTail(chat.host, chat.sessionId)).items)

beforeEach(async () => {
  // The stand-in chat's host clock: it refuses operation ids from later.
  vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
  paths.userData = mkdtempSync(join(tmpdir(), 'pause-all-goal-'))
  resetForkPauseAllCacheForTests()
  resetForkPauseAllGoalHoldForTests()
  goal = null
  turn = null
  turnsOpened = 0
  chat = await openCodexTestChat(answer)
  setStructuredAgentSessionHost(chat.host)
  const set = await changeGoal({ kind: 'set', objective: 'finish' })
  expect(set, JSON.stringify(set)).toMatchObject({ ok: true })
  expect(turnsOpened).toBe(1)
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await chat.dispose()
  await forkPauseAllGoalsSettled()
  resetForkPauseAllGoalHoldForTests()
  resetForkPauseAllCacheForTests()
  rmSync(paths.userData, { recursive: true, force: true })
  vi.useRealTimers()
})

it('opens no further goal turn while paused, says so, and goes on once at the release', async () => {
  await pauseAll(true)
  await vi.waitFor(() => expect(goal).toBe('paused'))
  await vi.waitFor(async () => expect(await chatText()).toContain('goal-held'))
  endTurn('completed')
  expect(turnsOpened).toBe(1)

  for (const change of [
    { kind: 'status', status: 'active' },
    { kind: 'set', objective: 'another' }
  ] as const) {
    const refused = await changeGoal(change)
    expect(refused).toMatchObject({ ok: false })
    expect(JSON.stringify(refused)).toContain('The goal was not started.')
  }
  expect(goal).toBe('paused')

  await pauseAll(false)
  await vi.waitFor(() => expect(goal).toBe('active'))
  expect(turnsOpened).toBe(2)
})

it('resumes no goal a person had paused, and neither holds nor starts one a Stop left idle', async () => {
  expect(await changeGoal({ kind: 'status', status: 'paused' })).toMatchObject({ ok: true })
  await pauseAll(true)
  await forkPauseAllGoalsSettled()
  await pauseAll(false)
  await forkPauseAllGoalsSettled()
  expect(goal).toBe('paused')

  expect(await changeGoal({ kind: 'status', status: 'active' })).toMatchObject({ ok: true })
  endTurn('interrupted')
  const before = turnsOpened
  await vi.waitFor(async () => expect(await chatText()).toContain('interrupted'))
  await pauseAll(true)
  await forkPauseAllGoalsSettled()
  expect(goal).toBe('active')
  await pauseAll(false)
  await forkPauseAllGoalsSettled()
  expect(turnsOpened).toBe(before)
  expect(await chatText()).not.toContain('goal-held')
})

it('holds a stopped goal once a turn shows it runs again, and releases a held one after a restart', async () => {
  endTurn('interrupted')
  await vi.waitFor(async () => expect(await chatText()).toContain('interrupted'))
  await pauseAll(true)
  await forkPauseAllGoalsSettled()
  expect(goal).toBe('active')
  // A person's message wakes the chat; its goal would go on after that turn.
  openTurn()
  await vi.waitFor(() => expect(goal).toBe('paused'))
  await vi.waitFor(async () => expect(await chatText()).toContain('goal-held'))
  await forkPauseAllGoalsSettled()

  resetForkPauseAllGoalHoldForTests()
  installForkPauseAllGoalHold()
  await pauseAll(false)
  await vi.waitFor(() => expect(goal).toBe('active'))
})
