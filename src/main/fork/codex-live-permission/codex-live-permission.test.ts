// BAD-2177: a mode picked while a Codex goal runs holds for the goal's own next turns. The real chat
// host and Codex adapter over a stand-in app-server that keeps a thread policy as Codex does: a turn
// runs at the policy the thread has when the turn opens, and Codex opens a goal's turns by itself.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionThreadGoalChange } from '#shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { CodexAppServerRequestError } from '../../codex/app-server/codex-app-server-request-error'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readRecord } from '../../codex/app-server/codex-item-field-readers'
import { readChatJournalTail } from '../chat-journal-tail'
import {
  CODEX_TEST_THREAD,
  openCodexTestChat,
  type CodexTestChat
} from '../mcp-down/mcp-down-codex-chat.test-fixture'

const CALLER = { callerKey: 'desktop:mode-test' }

let chat: CodexTestChat
let policy: { approval: unknown; sandbox: unknown }
let goal: string | null
let refuses: boolean
let refusesPause: boolean
let turn = 0
let clock = 1_700_000_100_000

function answer(method: string, params: Record<string, unknown>): unknown {
  if (method === 'thread/settings/update' && params.approvalPolicy !== undefined) {
    if (refuses) {
      throw new CodexAppServerRequestError(method, -32600, 'policy not allowed')
    }
    policy = {
      approval: params.approvalPolicy,
      sandbox: readRecord(params.sandboxPolicy).type
    }
    return {}
  }
  if (method === 'thread/goal/get') {
    return { goal: goal && { status: goal } }
  }
  if (method === 'thread/goal/set') {
    if (refusesPause && params.status === 'paused') {
      throw new CodexAppServerRequestError(method, -32600, 'goal not changed')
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
    return { goal: { status: goal } }
  }
  if (method === 'thread/goal/clear') {
    goal = null
    chat.notify('thread/goal/cleared', { threadId: CODEX_TEST_THREAD })
    return { cleared: true }
  }
  return undefined
}

/** Codex opens the goal's next turn; returns the policy that turn runs at. */
function openGoalTurn(): typeof policy {
  chat.notify('turn/started', {
    threadId: CODEX_TEST_THREAD,
    turn: { id: `turn-${(turn += 1)}`, status: 'inProgress' }
  })
  return policy
}
const endGoalTurn = (): void =>
  chat.notify('turn/completed', {
    threadId: CODEX_TEST_THREAD,
    turn: { id: `turn-${turn}`, status: 'completed', items: [] }
  })

function envelope(method: string, fields: Record<string, unknown>) {
  return {
    sessionId: chat.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(() => randomUUID(), (clock += 1)),
    expectedRuntimeFence: chat.host.deps.store.getRecord(chat.sessionId)?.lease.runtimeFence ?? 0,
    payloadFingerprint: computeAgentSessionPayloadFingerprint({
      method,
      sessionId: chat.sessionId,
      fields
    })
  }
}

async function pick(mode: AgentChatPermissionChoice): Promise<void> {
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
  const result = await chat.host.mutations.setOption(CALLER, {
    envelope: envelope('agentSession.setOption', fields),
    ...fields
  })
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
}

const changeGoal = (change: AgentSessionThreadGoalChange) =>
  chat.host.mutations.changeThreadGoal(CALLER, {
    envelope: envelope('agentSession.threadGoal', { change }),
    change
  })

const chatText = async (): Promise<string> =>
  JSON.stringify((await readChatJournalTail(chat.host, chat.sessionId)).items)

const FULL = { approval: 'never', sandbox: 'dangerFullAccess' }
const ASK = { approval: 'on-request', sandbox: 'readOnly' }

beforeEach(async () => {
  policy = ASK
  goal = null
  refuses = false
  refusesPause = false
  chat = await openCodexTestChat(answer)
  setStructuredAgentSessionHost(chat.host)
  await pick('full-access')
  await vi.waitFor(() => expect(policy).toEqual(FULL))
  expect(await changeGoal({ kind: 'set', objective: 'finish' })).toMatchObject({ ok: true })
  expect(openGoalTurn()).toEqual(FULL)
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await chat.dispose()
})

it('runs the next goal turn at the narrower mode, and the running one counts as the old mode', async () => {
  const running = () => chat.host.deps.adapter.runningPermissionMode?.(chat.sessionId)
  await pick('ask')
  await vi.waitFor(() => expect(policy).toEqual(ASK))
  expect(running()).toBe('full-access')
  endGoalTurn()
  expect(openGoalTurn()).toEqual(ASK)
  expect(running()).toBe('ask')
  expect(goal).toBe('active')
})

it('lets the newest of two quick picks stand', async () => {
  await Promise.all([pick('auto'), pick('ask')])
  await vi.waitFor(() => expect(policy).toEqual(ASK))
  // Resuming the goal waits for every pick's write first.
  expect(await changeGoal({ kind: 'status', status: 'active' })).toMatchObject({ ok: true })
  expect(policy).toEqual(ASK)
})

it('pauses the goal and says so when Codex refuses the mode, and resumes it only at that mode', async () => {
  refuses = true
  await pick('ask')
  await vi.waitFor(() => expect(goal).toBe('paused'))
  await vi.waitFor(async () =>
    expect(await chatText()).toContain('for the next turns of this goal, so Orca paused')
  )
  endGoalTurn()
  const resume = { kind: 'status', status: 'active' } as const
  const refused = await changeGoal(resume)
  expect(refused).toMatchObject({ ok: false })
  expect(JSON.stringify(refused)).toContain('to this goal. This goal change was not sent')
  expect(goal).toBe('paused')

  refuses = false
  expect(await changeGoal(resume)).toMatchObject({ ok: true })
  expect(goal).toBe('active')
  expect(openGoalTurn()).toEqual(ASK)
})

it("says the pick applies from the goal's next step, and from the next message without a goal", async () => {
  await pick('ask')
  await vi.waitFor(async () =>
    expect(await chatText()).toContain("Ask for approval applies from the goal's next step.")
  )
  expect(await chatText()).not.toContain('from your next message')

  expect(await changeGoal({ kind: 'clear' })).toMatchObject({ ok: true })
  endGoalTurn()
  openGoalTurn()
  await pick('full-access')
  await vi.waitFor(async () =>
    expect(await chatText()).toContain(
      'Full access applies from your next message. Stop this reply to apply it now.'
    )
  )
})

it('says the goal still runs in the old mode when Codex refuses the mode and the pause', async () => {
  refuses = true
  refusesPause = true
  await pick('ask')
  await vi.waitFor(async () => {
    const text = await chatText()
    expect(text).toContain('The goal still runs in the old mode. Press Stop to end it.')
    expect(text).toContain('codex-goal-old-mode')
  })
  expect(await chatText()).not.toContain('so Orca paused the goal')
  expect(await chatText()).not.toContain("from the goal's next step")
  expect(goal).toBe('active')
})

it('leaves the goal running at the narrower mode when a wider one is refused', async () => {
  await pick('ask')
  await vi.waitFor(() => expect(policy).toEqual(ASK))
  endGoalTurn()
  openGoalTurn()
  refuses = true
  await pick('full-access')
  await vi.waitFor(async () =>
    expect(await chatText()).toContain('Full access applies from your next message')
  )
  expect(goal).toBe('active')
  expect(policy).toEqual(ASK)
})
