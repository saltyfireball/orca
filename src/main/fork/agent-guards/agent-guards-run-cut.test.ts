// BAD-2219: an automation's run past its cap or time limit is stopped inside its turn, and its record
// names the limit; a person's turn is not cut. The path is the real one: the reuse launch, the chat
// host and its journal, the usage ledger's frames, the guards service, the automation service and a
// real Store. Only the agent process and the tab publication are scripted.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import { AutomationService } from '../../automations/automation-service'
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
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { withFlatParts } from '../flat-runtime.test-fixture'
import { assistantFrame } from '../usage-ledger/usage-ledger-fixtures'
import {
  forkUsageLedgerClear,
  forkUsageLedgerObserveClaudeEvent,
  installForkUsageLedgerService
} from '../usage-ledger/usage-ledger-service'
import {
  forkAgentGuardEngine,
  forkAgentGuardEntries,
  forkAgentGuardSetAutomationCap,
  forkAutomationNoteLaunch,
  startForkAgentGuards
} from './agent-guards-service'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case sets the host before it is read.
const live = vi.hoisted(() => ({ host: undefined as unknown, dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => live.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))
vi.mock('../../orca-profiles/profile-storage-paths', async (original) => ({
  ...(await original<object>()),
  getProfileUserDataPath: () => live.dir
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => live.host,
  onStructuredAgentSessionHostChanged: () => () => {}
}))
vi.mock('../../runtime/session-tabs/chat/background-chat-tab-publication', () => ({
  publishChatTabInBackground: async () => undefined
}))

let store: ReturnType<typeof createStore>
let rig: QueuedMessageTestRig
let flush: () => void
let calls = 0

beforeAll(async () => {
  // The rig's own clock; only Date is fixed, timers stay real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  live.dir = mkdtempSync(join(tmpdir(), 'orca-run-cut-'))
  testState.dir = live.dir
  store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'demo', badgeColor: '#fff', addedAt: 1 })
  flush = installForkUsageLedgerService({
    filePath: join(live.dir, 'ledger.json'),
    readSettings: () => undefined,
    chatMeta: () => undefined
  })
  vi.stubEnv('VITEST', '')
  startForkAgentGuards(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guards read only these runtime parts.
    withFlatParts({
      requireStore: () => store,
      getWorktreePs: async () => ({ worktrees: [] }),
      getTerminalHandleForPaneKey: () => null
    }) as never
  )
  await vi.waitFor(() => expect(forkAgentGuardEngine()).not.toBeNull(), { timeout: 10_000 })
  vi.unstubAllEnvs()
})
afterAll(async () => {
  flush()
  await closeTestStores()
  vi.useRealTimers()
  rmSync(live.dir, { recursive: true, force: true })
})
beforeEach(async () => {
  vi.setSystemTime(NOW)
  await forkUsageLedgerClear()
  rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  live.host = rig.host
})
afterEach(async () => {
  await forkAgentGuardEngine()?.resume(SESSION)
  await rig.dispose()
})

/** One call of the running turn: 10k input tokens of a $3 per million model, so $0.03. */
const spendThreeCents = (): void => {
  calls += 1
  forkUsageLedgerObserveClaudeEvent({
    type: 'message',
    sessionId: SESSION,
    message: assistantFrame({ id: `call-${calls}`, input: 10_000 })
  })
}

/** What the chat spent before this run: never counted as this run's. */
const spentEarlier = (): void => {
  vi.setSystemTime(NOW - 5)
  spendThreeCents()
  vi.setSystemTime(NOW)
}

async function runningTurn(messageId: string, startedAt = NOW): Promise<void> {
  await rig.settleAccepted(messageId, 'turn-1')
  const { providerItemId } = (await rig.submission(messageId))!
  rig
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'turn-1' },
      { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: providerItemId!, startedAt },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await rig.host.flushStreamedEvents(SESSION)
  await vi.waitFor(() => expect(rig.host.readStatusSummary(SESSION)?.status).toBe('working'))
}

/** The automation's run, launched into the chat and working in its own turn. */
async function runningRun(startedAt?: number) {
  const automation = store.createAutomation({
    name: 'Nightly tidy',
    prompt: 'Tidy the notes',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: Date.now()
  })
  const run = store.parts.automations.createAutomationRun(automation, Date.now(), 'scheduled')
  const dispatchedAt = Date.now()
  const launched = await reuseAutomationChat(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the chat launch reads only these runtime fields.
    withFlatParts({
      openAgentSessionRecordStore: async () => rig.store,
      ensureStructuredAgentSessionHost: async () => undefined
    }) as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these request fields.
    {
      automation: {
        ...automation,
        workspaceId: HOST_TEST_LOCATION.workspaceId,
        reuseSession: true
      },
      run,
      runs: [
        {
          id: 'r0',
          automationId: automation.id,
          sessionKind: 'chat',
          chatSessionId: SESSION,
          createdAt: 1
        }
      ],
      gate: { check: () => {}, accept: () => {}, open: () => true }
    } as unknown as AutomationChatLaunchRequest
  )
  expect(launched?.chatSessionId).toBe(SESSION)
  store.parts.automations.updateAutomationRun({
    runId: run.id,
    status: 'dispatched',
    sessionKind: 'chat',
    chatSessionId: SESSION,
    dispatchedAt
  })
  await eventually(() => {
    if (rig.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      rig.proveOpen()
    }
    expect(rig.dispatch).toHaveBeenCalledTimes(1)
  })
  await runningTurn(rig.dispatch.mock.calls[0]![0].clientMessageId, startedAt)
  return {
    automation,
    /** As the launch runner notes it, once its caps are set. */
    note: () => forkAutomationNoteLaunch(automation.id, { chatSessionId: SESSION }, dispatchedAt),
    /** The result the run's observer reports for an interrupted turn. */
    settle: async (status: 'completed' | 'dispatch_failed') => {
      await new AutomationService(store).markDispatchResult({
        runId: run.id,
        status,
        ...(status === 'completed'
          ? { error: null }
          : automationRunFailure('agentInterruptedOpenChat', { agent: 'Claude' }))
      })
      return store.listAutomationRuns(automation.id)[0]!
    }
  }
}

const stops = (): number => rig.cancelTurn.mock.calls.length + rig.interruptTurn.mock.calls.length
/** Every check asked so far has run. */
const checked = () => forkAgentGuardEngine()!.checkRun(SESSION, false)

it('stops a run inside its turn at the usage update that passes the cap, and its record says so', async () => {
  spentEarlier()
  const { automation, note, settle } = await runningRun()
  await forkAgentGuardSetAutomationCap(automation.id, { runUsd: 0.05 })
  note()
  spendThreeCents()
  await checked()
  expect(stops()).toBe(0)
  expect(forkAgentGuardEntries()[0]?.state).not.toBe('paused')

  spendThreeCents()
  await vi.waitFor(() => expect(stops()).toBe(1), { timeout: 3000 })
  await checked()
  expect(forkAgentGuardEntries()).toMatchObject([
    {
      sessionId: SESSION,
      state: 'paused',
      reason: 'spend',
      scope: 'automation-run',
      spentUsd: 0.06
    }
  ])
  expect(await settle('dispatch_failed')).toMatchObject({
    status: 'dispatch_failed',
    error: "Stopped: this run's estimated spend of $0.06 passed its spend cap of $0.05 a run."
  })
})

it('leaves a run just under its cap to finish', async () => {
  spentEarlier()
  const { automation, note, settle } = await runningRun()
  await forkAgentGuardSetAutomationCap(automation.id, { runUsd: 0.07 })
  note()
  spendThreeCents()
  spendThreeCents()
  await checked()
  expect(stops()).toBe(0)
  expect(await settle('completed')).toMatchObject({ status: 'completed', error: null })
})

it('does not cut the turn once a person wrote in it', async () => {
  spentEarlier()
  const { automation, note } = await runningRun()
  await forkAgentGuardSetAutomationCap(automation.id, { runUsd: 0.05 })
  note()
  const { id, result } = rig.send('Wait, keep the drafts folder')
  await result
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  await rig.settleAccepted(id, 'steer-1')
  spendThreeCents()
  spendThreeCents()
  await checked()
  expect(stops()).toBe(0)
})

it('stops a run past its time limit when its spend is not counted', async () => {
  const minute = 60_000
  const { automation, note, settle } = await runningRun(NOW - 44 * minute)
  await forkAgentGuardSetAutomationCap(automation.id, { runMinutes: 45 })
  note()
  await forkAgentGuardEngine()!.checkRun(SESSION, true)
  expect(stops()).toBe(0)
  await forkAgentGuardSetAutomationCap(automation.id, { runMinutes: 43 })
  await forkAgentGuardEngine()!.checkRun(SESSION, true)
  expect(stops()).toBe(1)
  expect(forkAgentGuardEntries()).toMatchObject([{ state: 'paused', reason: 'time', minutes: 43 }])
  expect((await settle('dispatch_failed')).error).toBe(
    'Stopped: this run passed its time limit of 43 minutes.'
  )
})
