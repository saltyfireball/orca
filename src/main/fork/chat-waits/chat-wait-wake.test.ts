// BAD-1861: a chat's wait wakes the chat that made it, through the real chat launch, reuse, chat host
// and journal with a scripted Claude; the host process restarts between saving it and its time, as
// an app update or a crash restarts it. A wait whose chat is gone fails saying so and starts no chat.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  launchAutomationChatAgent,
  type AutomationChatLaunchRequest
} from '../../automations/launch/automation-chat-agent-launch'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { withFlatParts } from '../flat-runtime.test-fixture'

const live = vi.hoisted(() => ({ host: undefined as unknown }))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => live.host,
  onStructuredAgentSessionHostChanged: () => () => {}
}))
vi.mock('../../runtime/session-tabs/chat/background-chat-tab-publication', () => ({
  publishChatTabInBackground: async () => undefined
}))
const launchAgentOnHost = vi.hoisted(() => vi.fn())
vi.mock('../mcp-profiles/mcp-background-launch', () => ({
  launchBackgroundAgentOnHost: launchAgentOnHost
}))

const PROMPT = 'CI should be done by now: read the run and report'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  live.host = undefined
  launchAgentOnHost.mockReset()
})

function launch(current: QueuedMessageTestRig, wakeChat: string) {
  const runtime = withFlatParts({
    openAgentSessionRecordStore: async () => current.store,
    resolveManagedTerminalWorkspaceTarget: async () => ({
      scope: {},
      managedWorktree: { id: HOST_TEST_LOCATION.workspaceId, hostId: 'local' }
    }),
    ensureStructuredAgentSessionHost: async () => undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the chat launch reads only these fields.
  const request = {
    automation: {
      id: 'wait-1',
      name: 'CI check',
      agentId: 'claude',
      workspaceMode: 'existing',
      workspaceId: HOST_TEST_LOCATION.workspaceId,
      prompt: PROMPT,
      reuseSession: true,
      once: { by: NOW },
      forkWakeChat: wakeChat,
      forkMaker: { kind: 'agent', session: SESSION, machine: { kind: 'this' } }
    },
    run: {
      id: 'run-1',
      title: 'CI check',
      trigger: 'scheduled',
      scheduledFor: NOW,
      createdAt: NOW
    },
    target: { repo: { id: 'repo-1' } },
    // A wait has no earlier run: the chat comes from the wait itself.
    runs: [],
    gate: createAutomationLaunchGate(() => true)
  } as unknown as AutomationChatLaunchRequest
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch calls only these two.
  return launchAutomationChatAgent(runtime as unknown as OrcaRuntimeService, request)
}

function dispatchedTexts(current: QueuedMessageTestRig): string[] {
  return current.dispatch.mock.calls.map(([input]) =>
    input.body.blocks
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
  )
}

describe("a chat's wait (BAD-1861)", () => {
  it('wakes the chat that made it after the host restarted, as the wait', async () => {
    rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    const current = rig
    await current.quitRestartHostProcess()
    live.host = current.host
    const woke = await launch(current, SESSION)
    expect(woke).toMatchObject({ sessionKind: 'chat', chatSessionId: SESSION })
    await eventually(() => {
      if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
        current.proveOpen()
      }
      // v1.4.314: upstream heads an automation run's text with its own source line.
      expect(dispatchedTexts(current).some((text) => text.includes(PROMPT))).toBe(true)
    })
    const body = current.dispatch.mock.calls.at(-1)![0].body
    expect(body).toMatchObject({
      origin: 'automation-run',
      automationRun: { automation: { name: 'CI check' } }
    })
    expect(launchAgentOnHost).not.toHaveBeenCalled()
  })

  it('reports a chat that is gone and starts no new chat', async () => {
    rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    live.host = rig.host
    await expect(launch(rig, '22222222-2222-4222-8222-222222222222')).rejects.toThrow(
      'The chat that made the wait "CI check" was closed, so the wait did not wake it, and no new chat was started.'
    )
    expect(launchAgentOnHost).not.toHaveBeenCalled()
    expect(rig.dispatch).not.toHaveBeenCalled()
  })
})
