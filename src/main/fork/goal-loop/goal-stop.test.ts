// BAD-2373: a person's Stop pauses the chat's goal. The live goal loop, the real cancel method, a real
// chat host with its journal and status, and the real candidate list and send; the provider is a stand-in.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/chat-pane-address'
import { structuredAgentSessionAgentStatus } from '#shared/agent-session/view/structured-agent-session-agent-status'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { mainAgentTurnInterrupted } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { withFlatParts } from '../flat-runtime.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../../runtime/rpc/methods/structured-agent-session-cancel-method'
import { forkChatStopParams } from '../chat-host-turn-stop'
import { goalLoopService, startForkGoalLoop } from './goal-live'
import type { GoalLoopRuntime } from './goal-service'
import { goalLoopPath, readGoals } from './goal-store'

const CHAT = '7c2e9a14-5b3d-4f60-8e21-9a4d0b6c3f58'
const MINUTE = 60_000
const lab = vi.hoisted(() => ({ data: '' }))
vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProfileUserDataPath: () => lab.data
}))
vi.mock('../fork-backoff-timer', () => ({ startForkBackoffTimer: () => () => {} }))

let rig: QueuedMessageTestRig
let runtime: GoalLoopRuntime

const after = (ms: number): void => void vi.setSystemTime(Date.now() + ms)
const goal = async () => (await goalLoopService().list()).goals[0]!
const sweep = async () => {
  after(MINUTE)
  await goalLoopService().sweep()
}
const goalTexts = () =>
  rig.dispatch.mock.calls.filter(([c]) => JSON.stringify(c.body).includes('Goal not met yet'))

function row() {
  const summary = rig.host.readStatusSummary(CHAT)
  if (!summary || summary.status === null) {
    return []
  }
  const at = summary.statusStartedAt ?? summary.updatedAt
  const { mainAgent, ...status } = structuredAgentSessionAgentStatus({
    ...summary,
    status: summary.status
  })
  return [
    {
      paneKey: `${structuredAgentSessionTabId(CHAT)}:leaf-1`,
      parentPaneKey: null,
      ...status,
      mainAgent: { ...mainAgent, stateStartedAt: at },
      interrupted: mainAgentTurnInterrupted(mainAgent),
      agentType: 'codex',
      prompt: summary.latestPrompt,
      stateStartedAt: at,
      updatedAt: at
    }
  ]
}

const fence = (): number => rig.store.getConversation(CHAT)!.currentFence!

async function turn(id: string, state: 'running' | 'interrupted' | 'completed') {
  await rig.journal(CHAT).appendItem(
    { provider: 'codex', threadId: THREAD, turnId: `turn-of-${id}`, ordinal: 0 },
    {
      kind: 'turn',
      turnId: `turn-of-${id}`,
      startedAt: Date.now(),
      userItemId: agentJournalSubmissionKey(id),
      ...(state === 'running' ? { state } : { state, completedAt: Date.now() })
    },
    { fence: fence(), turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const ended = state === 'running' ? 'working' : 'done'
  await vi.waitFor(() => expect(row()[0]?.state).toBe(ended), 5000)
}

const WINDOW = { caller: { kind: 'desktop' } }
const PHONE = {
  caller: { kind: 'paired-device', deviceId: 'phone' },
  clientKind: 'mobile',
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}
const AGENT = { caller: { kind: 'local-cli' }, orchestrationCaller: {} }

async function stop(ctx: object) {
  const params = forkChatStopParams(rig.host, CHAT)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cancel reads only the runtime and the caller
  return STRUCTURED_AGENT_SESSION_CANCEL_METHOD.handler(params, { runtime, ...ctx } as never)
}

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  lab.data = mkdtempSync(join(tmpdir(), 'goal-stop-'))
})
afterAll(() => {
  vi.useRealTimers()
  rmSync(lab.data, { recursive: true, force: true })
})
beforeEach(async () => {
  rig = await createQueuedMessageTestRig({
    sessionId: CHAT,
    restartable: true,
    now: () => Date.now()
  })
  setStructuredAgentSessionHost(rig.host)
  const repo = { id: 'repo', path: lab.data, kind: 'git' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what the goal loop and the cancel read
  runtime = withFlatParts({
    requireStore: () => ({
      getSettings: () => ({}),
      getRepo: () => repo,
      getRepos: () => [repo],
      getGitHubCache: () => ({ pr: {}, issue: {} })
    }),
    openAgentSessionRecordStore: async () => rig.store,
    getWorktreePs: async () => ({
      worktrees: [
        {
          worktreeId: 'repo::/checkout',
          displayName: 'demo',
          repo: 'demo',
          path: lab.data,
          agents: row()
        }
      ]
    }),
    getExistingOrchestrationDb: () => null,
    startupWorkerAuthority: { isPending: () => false }
  }) as unknown as GoalLoopRuntime
  startForkGoalLoop(runtime)
})
afterEach(async () => {
  await goalLoopService().clear(CHAT)
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

async function running() {
  const id = await rig.workingSend({ personsMessage: true })
  await goalLoopService().set({ id: CHAT, untilCmd: 'false' })
  await takes(id)
  await turn(id, 'running')
  after(MINUTE)
  return id
}

const takes = (id: string): Promise<void> => rig.settleAccepted(id, id)

/** A chat with a goal, stopped in its turn. */
async function stopped(ctx: object): Promise<void> {
  const id = await running()
  expect(await stop(ctx)).toMatchObject({ ok: true, value: { cancelled: true } })
  await turn(id, 'interrupted')
  await sweep()
  await sweep()
}

/** A message refused while the stopped process still ends goes at the next sweep. */
async function goesOn(): Promise<void> {
  await vi.waitFor(() => {
    void sweep()
    expect(goalTexts()).toHaveLength(1)
  }, 5000)
  await takes(goalTexts()[0]![0].clientMessageId)
  await vi.waitFor(async () => expect(await goal()).toMatchObject({ rounds: 1 }), 5000)
}

async function laterTurn(text: string, who: { internal: true } | { personsMessage: true }) {
  after(MINUTE)
  const sent = rig.send(text, undefined, { ...who, fence: fence() })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(rig.dispatch.mock.calls.at(-1)?.[0].clientMessageId).toBe(sent.id))
  await takes(sent.id)
  await turn(sent.id, 'running')
  after(MINUTE)
  await turn(sent.id, 'completed')
}

it.each([
  ['the window', WINDOW],
  ['a phone', PHONE]
])('sends nothing after a Stop from %s, not even when other mail ran a turn', async (_who, ctx) => {
  await stopped(ctx)
  expect(await goal()).toMatchObject({ status: 'active', stoppedAt: expect.any(Number) })
  await laterTurn('You have 1 new orchestration message', { internal: true })
  await sweep()
  expect(goalTexts()).toHaveLength(0)
  const saved = await readGoals(goalLoopPath(lab.data))
  expect(saved.get(CHAT)?.stoppedAt).toEqual(expect.any(Number))
})

it("goes on after the person's own next message", async () => {
  await stopped(WINDOW)
  await laterTurn('carry on', { personsMessage: true })
  await goesOn()
  expect((await goal()).stoppedAt).toBeUndefined()
})

it('goes on from the stopped turn after a resume', async () => {
  await stopped(WINDOW)
  expect(await goalLoopService().resume(CHAT.slice(0, 8))).toEqual({ id: CHAT, resumed: true })
  await goesOn()
})

it('starts again with a new goal', async () => {
  await stopped(WINDOW)
  await goalLoopService().set({ id: CHAT, untilCmd: 'false' })
  await goesOn()
})

it("is not paused by an agent's stop, nor by a turn that ends by itself", async () => {
  const id = await running()
  await turn(id, 'completed')
  await goesOn()
  expect(await stop(AGENT)).toMatchObject({ value: { cancelled: true } })
  expect((await goal()).stoppedAt).toBeUndefined()
})
