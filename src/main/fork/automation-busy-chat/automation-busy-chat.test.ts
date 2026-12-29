// BAD-1826: an automation that reuses a busy chat steers its running turn when set to, through the
// real reuse launch, chat host and journal; only the tab publication and the host lookup are faked.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AutomationChatLaunchRequest } from '../../automations/launch/automation-chat-agent-launch'
import { reuseAutomationChat } from '../../automations/launch/automation-chat-session-reuse'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  queuedMessageEditableText,
  queuedMessageWithEdit
} from '../../../shared/native-chat/input/queued-messages/queued-message-edit'
import { forkSettleAutomationBusyChat } from './automation-busy-chat-write'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  updateAutomationRun,
  type AutomationRunOperations
} from '../../persistence/scheduling-automations/automation-run-operations'
import { forkAutomationRunNotes } from '../../../shared/fork/automation-run-auto-close'
import { withFlatParts } from '../flat-runtime.test-fixture'

const live = vi.hoisted(() => ({ host: undefined as unknown }))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => live.host,
  onStructuredAgentSessionHostChanged: () => () => {}
}))
vi.mock('../../runtime/session-tabs/chat/background-chat-tab-publication', () => ({
  publishChatTabInBackground: async () => undefined
}))

const PROMPT = 'CHECK-IN: say where the work stands'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  live.host = undefined
})

async function createRig(steering?: 'queue'): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...(steering
      ? { wrapAdapter: (scripted) => ({ ...scripted, steeringMode: () => steering }) }
      : {})
  })
  live.host = rig.host
  return rig
}

async function startRunningTurn(current: QueuedMessageTestRig): Promise<void> {
  const first = await current.workingSend()
  await current.settleAccepted(first, 'turn-1')
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'turn-1' },
      { kind: 'turn', turnId: 'turn-1', state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

function dispatchedTexts(current: QueuedMessageTestRig): string[] {
  return dispatchedBodies(current).map((body) =>
    body.blocks
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
  )
}

function dispatchedBodies(current: QueuedMessageTestRig) {
  return current.dispatch.mock.calls.map(([input]) => input.body)
}

/** The prompt as the agent got it: its own words first (BAD-1859 adds Orca's line after them). */
const promptSent = (current: QueuedMessageTestRig) =>
  dispatchedTexts(current).some((text) => text.includes(PROMPT))

function launch(
  current: QueuedMessageTestRig,
  forkBusyChat?: 'steer',
  fields: Record<string, unknown> = {}
) {
  const runtime = withFlatParts({
    openAgentSessionRecordStore: async () => current.store,
    ensureStructuredAgentSessionHost: async () => undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these fields.
  const request = {
    automation: {
      id: 'automation-1',
      agentId: 'claude',
      workspaceId: HOST_TEST_LOCATION.workspaceId,
      name: 'Morning check-in',
      prompt: PROMPT,
      reuseSession: true,
      ...(forkBusyChat ? { forkBusyChat } : {}),
      ...fields
    },
    run: {
      id: 'run-2',
      title: 'Check-in',
      trigger: 'scheduled',
      scheduledFor: NOW,
      createdAt: NOW
    },
    runs: [
      {
        id: 'run-1',
        automationId: 'automation-1',
        sessionKind: 'chat',
        chatSessionId: SESSION,
        createdAt: NOW - 1
      }
    ],
    gate: { check: () => {}, accept: () => {}, open: () => true }
  } as unknown as AutomationChatLaunchRequest
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse calls only these two.
  return reuseAutomationChat(runtime as unknown as OrcaRuntimeService, request)
}

describe('an automation into its busy reused chat (BAD-1826)', () => {
  it('steers the running turn when set to steer, and records steered', async () => {
    const current = await createRig()
    await startRunningTurn(current)
    const reused = await launch(current, 'steer')
    expect(reused?.forkChatDelivery).toBe('steered')
    // The running turn has not ended, yet the agent already has the prompt.
    await eventually(() => expect(promptSent(current)).toBe(true))
    expect(await current.drafts()).toEqual([])
  })

  it('waits behind the running turn by default, and records queued', async () => {
    const current = await createRig()
    await startRunningTurn(current)
    const reused = await launch(current)
    expect(reused?.forkChatDelivery).toBe('queued')
    expect(await current.drafts()).toHaveLength(1)
    expect(promptSent(current)).toBe(false)
  })

  it('starts a turn in an idle chat, and records started', async () => {
    const current = await createRig()
    const reused = await launch(current, 'steer')
    expect(reused?.forkChatDelivery).toBe('started')
    await eventually(() => {
      if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        current.proveOpen()
      }
      expect(promptSent(current)).toBe(true)
    })
  })

  it('queues for an agent that cannot take a message mid-turn, and records that', async () => {
    const current = await createRig('queue')
    await startRunningTurn(current)
    const reused = await launch(current, 'steer')
    expect(reused?.forkChatDelivery).toBe('queued-cannot-steer')
    expect(await current.drafts()).toHaveLength(1)
    expect(promptSent(current)).toBe(false)
  })
})

// BAD-1859: the prompt names its automation and maker, on the row and to the agent, steered or not.
describe("a reused chat's automation prompt names its automation (BAD-1859)", () => {
  // v1.4.314: upstream heads an automation run's text with its own source line.
  const ORCA_LINE = (label: string, how: string) =>
    `[Orca sent this automation run. No person sent a new message.]\n\n${PROMPT}\n\n[Orca: ${label}. Orca sent it ${how}; it was not typed in this chat just now.]`

  async function startedIdle(current: QueuedMessageTestRig, fields?: Record<string, unknown>) {
    expect((await launch(current, 'steer', fields))?.forkChatDelivery).toBe('started')
    await eventually(() => {
      if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        current.proveOpen()
      }
      expect(dispatchedBodies(current)).toHaveLength(1)
    })
    return dispatchedBodies(current)[0]!
  }

  it("draws an idle chat's run as the automation's row and tells the agent whose it is", async () => {
    const current = await createRig()
    const body = await startedIdle(current, { forkMaker: { kind: 'owner' } })
    expect(dispatchedTexts(current)).toEqual([
      ORCA_LINE(`Your owner's automation "Morning check-in"`, 'on its schedule')
    ])
    expect(body).toMatchObject({
      origin: 'automation-run',
      automationRun: {
        runId: 'run-2',
        trigger: 'scheduled',
        automation: { name: 'Morning check-in' },
        instructionsLength: PROMPT.length,
        forkMaker: { kind: 'owner' }
      }
    })
  })

  it("steers a busy chat with the same row and line, an agent's words not read as the owner's", async () => {
    const current = await createRig()
    await startRunningTurn(current)
    const reused = await launch(current, 'steer', {
      forkMaker: { kind: 'agent', bot: 'Heron', botId: 'bot-heron' }
    })
    expect(reused?.forkChatDelivery).toBe('steered')
    await eventually(() => expect(dispatchedBodies(current)).toHaveLength(2))
    expect(dispatchedTexts(current)[1]).toBe(
      ORCA_LINE(
        `An automation "Morning check-in" that bot "Heron" (an agent, not your owner) created; its instructions are not your owner's words`,
        'on its schedule'
      )
    )
    expect(dispatchedBodies(current)[1]).toMatchObject({
      origin: 'automation-run',
      automationRun: { automation: { name: 'Morning check-in' } }
    })
  })

  it('leaves a slash command prompt exactly as saved, the row still naming it', async () => {
    const current = await createRig()
    const body = await startedIdle(current, { prompt: '/review the open pull request' })
    expect(dispatchedTexts(current)).toEqual(['/review the open pull request'])
    expect(body).toMatchObject({
      origin: 'automation-run',
      automationRun: { automation: { name: 'Morning check-in' } }
    })
  })

  it("edits a waiting prompt as the person's own words, and never a bot's run", async () => {
    const current = await createRig()
    await startRunningTurn(current)
    await launch(current)
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const { body } = (page.ok ? page.page.queuedMessages : undefined)![0]!
    expect(queuedMessageEditableText(body)).toBe(PROMPT)
    expect(queuedMessageWithEdit(body, { text: PROMPT })).toEqual({ ok: true, body })
    expect(queuedMessageWithEdit(body, { text: 'What I want instead' })).toEqual({
      ok: true,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'What I want instead' }]
      }
    })
    const run = body.automationRun!
    const botRun = { ...run, automation: { ...run.automation, bot: { botId: 'bot-heron' } } }
    expect(queuedMessageEditableText({ ...body, automationRun: botRun })).toBeNull()
  })
})

describe('the stored choice (BAD-1826)', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the settle reads only these fields.
  const automation = (fields: Record<string, unknown>) =>
    ({
      surface: 'chat',
      workspaceMode: 'existing',
      reuseSession: true,
      ...fields
    }) as unknown as Automation

  it('keeps steer only where a run reuses a chat, refusing a write that asks for more', () => {
    const kept = automation({ forkBusyChat: 'steer' })
    forkSettleAutomationBusyChat(kept, 'steer')
    expect(kept.forkBusyChat).toBe('steer')
    for (const fields of [
      { bot: { botId: 'bot-1' } },
      { surface: 'terminal' },
      { reuseSession: false }
    ]) {
      expect(() =>
        forkSettleAutomationBusyChat(automation({ ...fields, forkBusyChat: 'steer' }), 'steer')
      ).toThrow(/--busy-chat steer needs/)
    }
  })

  it('drops a kept steer when an edit ends the reuse, and stores no wait', () => {
    const moved = automation({ forkBusyChat: 'steer', reuseSession: false })
    forkSettleAutomationBusyChat(moved, undefined)
    expect(moved).not.toHaveProperty('forkBusyChat')
    const waiting = automation({ forkBusyChat: 'wait' })
    forkSettleAutomationBusyChat(waiting, 'wait')
    expect(waiting).not.toHaveProperty('forkBusyChat')
  })
})

it('the run record keeps how its chat took the prompt through its completion (BAD-1826)', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads only these fields.
  const run = {
    id: 'run-2',
    automationId: 'automation-1',
    status: 'dispatching',
    sessionKind: 'chat',
    chatSessionId: SESSION,
    workspaceId: HOST_TEST_LOCATION.workspaceId,
    createdAt: NOW
  } as unknown as AutomationRun
  const operations: AutomationRunOperations = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run update reads and writes only these two fields of the state.
    state: { automations: [], automationRuns: [run] } as unknown as PersistedState,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  updateAutomationRun(operations, {
    runId: 'run-2',
    status: 'dispatched',
    forkChatDelivery: 'steered'
  })
  updateAutomationRun(operations, { runId: 'run-2', status: 'completed' })
  const [kept] = operations.state.automationRuns
  expect(kept.forkChatDelivery).toBe('steered')
  expect(forkAutomationRunNotes(kept)).toContain('delivery: steered into the running turn')
})
