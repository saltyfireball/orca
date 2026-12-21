// BAD-2001: GitHub rules with no from= and an outsider's pull request, through the connector's real
// run hook: createConnectorCloud's machine, handed each raw delivery by the poll client's
// dispatchDelivery, into a real store, AutomationService, run writer and bot dispatcher. An
// outsider's pull request opened, pushed or finishing CI starts no rule and folds into no run; it is
// kept as a skipped run with the reason. The owner's and a Who can ask member's still start it.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationEventTrigger
} from '../../../shared/automation-event-triggers'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import type { ConnectorCloud, ConnectorCloudOptions } from '../../connector-cloud/connector-cloud'
import {
  createConnectorCloud,
  type ConnectorCloudHost
} from '../../connector-cloud/connector-cloud-install'
import { dispatchDelivery } from '../../connector-cloud/connector-deliveries'
import { fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import type { ExternalConversationHost } from '../../external-conversations/external-conversation-host'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import type { Store } from '../../persistence/loading-store/store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { GITHUB_OUTSIDE_REASON } from '../blackfish-connector/ci-failed-asker'
import { registerForkInboxSource } from '../idle-recovery/idle-recovery-sources'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const OWNER = '100'
const MEMBER = '300'
const OUTSIDER = '400'
const START = Date.UTC(2026, 11, 20, 12, 0, 0)
let clock = START
let orchestration: OrchestrationDb

type Deliver = (
  rule: string,
  event: Record<string, unknown> & { key: string; actorId: string }
) => Promise<boolean>

function machineOf(cloud: ConnectorCloud | null) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the options the connector was made with; the poll client reads its machine from them.
  const options = (cloud as unknown as { options: ConnectorCloudOptions } | null)?.options
  if (!options) {
    throw new Error('no connector cloud')
  }
  return options.machine
}

/** A bot automation with these rules, and a deliver that hands the connector a raw trigger delivery. */
async function setup(rules: AutomationEventTrigger[]) {
  const store: Store = await createStore()
  const bot = seedBot(store, {
    members: [
      { id: MEMBER, name: 'sample-member', source: 'github' },
      // The same id on another service is not a GitHub member.
      { id: OUTSIDER, name: 'slack-namesake', source: 'slack' }
    ]
  })
  const automation = seedBotAutomation(
    store,
    bot,
    {},
    { name: 'Review pull requests', ...EVENT_ONLY_SCHEDULE, on: rules }
  )
  const sessions = fakeSessions()
  sessions.startConversation.mockImplementation(async () => ({
    sessionId: randomUUID(),
    clientMessageId: 'message',
    fingerprint: 'fingerprint'
  }))
  const { results } = fakeResults()
  const service = new AutomationService(store, {
    tickMs: 60_000,
    botDispatcher: createBotAutomationDispatcher(sessions, results)
  })
  const runtime = {
    runAutomationForEvent: (...args: Parameters<AutomationService['runForEvent']>) =>
      service.runForEvent(...args),
    onBotsWritten: () => () => {},
    botItems: { slackDrain: null },
    getOrchestrationDb: () => orchestration,
    showManagedTerminalWorkspace: async () => {
      throw new Error('selector_not_found')
    }
  }
  const cloud = createConnectorCloud({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a trigger delivery reaches only these runtime members; the rest of the host is read lazily for other kinds.
    runtime: runtime as unknown as ConnectorCloudHost['runtime'],
    store,
    userDataPath: testState.dir,
    kind: 'serve',
    isFenced: () => false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: read only for a bot on GitHub's hello and a webhook's call, neither of which these deliveries are.
    gitHubInstallations: {} as ConnectorCloudHost['gitHubInstallations'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    webhooks: {} as ConnectorCloudHost['webhooks'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    google: {} as ConnectorCloudHost['google']
  })
  const machine = machineOf(cloud)
  const seam = fakeSeam().seam
  const deliver: Deliver = async (rule, event) => {
    clock += 1_000
    vi.setSystemTime(clock)
    const raw = {
      kind: 'trigger',
      deliveryId: `del-${event.key}`,
      expiresAt: clock + 60_000,
      conversation: { source: 'github', externalId: `acme/web:${event.key}` },
      automationId: automation.id,
      triggerId: rule,
      botId: bot.id,
      event: {
        occurredAt: clock,
        place: 'acme/web',
        ...(event.actorId === OWNER ? { fromOwner: true } : {}),
        ...event
      }
    }
    const dispatched = dispatchDelivery(
      seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a trigger delivery never reaches the conversation host.
      {} as ExternalConversationHost,
      machine,
      raw,
      (expiresAt) => expiresAt - Date.now()
    )
    return (await dispatched?.done)?.outcome === 'accepted'
  }
  const runs = () =>
    store.listAutomationRuns(automation.id).toSorted((a, b) => a.createdAt - b.createdAt)
  return { store, bot, automation, sessions, deliver, runs }
}

describe('GitHub rules through the connector run hook', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-connector-run-guard-test-'))
    clock = START
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(clock)
    vi.stubEnv('ORCA_CLOUD_API_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ORCA_CLOUD_CLIENT_ID', 'connector-run-guard-test')
    setAppEnvironment({
      getPath: () => testState.dir,
      getAppPath: () => testState.dir,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    orchestration = new OrchestrationDb(':memory:')
    registerForkInboxSource({
      id: 'pr-loop',
      items: async () => [],
      answer: async () => null,
      dismiss: async () => false
    })
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    orchestration.close()
    await closeTestStores()
    removeTreeSync(testState.dir)
  })

  const rule = (id: string, event: string, extra: object = {}): AutomationEventTrigger =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a saved github rule, as the CLI writes it.
    ({ id, source: 'github', event, in: ['acme/web'], ...extra }) as AutomationEventTrigger

  it("starts no rule without from= for an outsider's pull request, and keeps each as a skipped run", async () => {
    const events = ['pr_opened', 'pr_pushed', 'pr_ready', 'ci_failed']
    const { deliver, runs, sessions } = await setup(events.map((event) => rule(event, event)))
    for (const event of events) {
      expect(
        await deliver(event, {
          key: `outside-${event}`,
          actorId: OUTSIDER,
          actor: 'sample-outsider',
          subject: 'acme/web#7'
        })
      ).toBe(false)
    }
    expect(sessions.startConversation).not.toHaveBeenCalled()
    expect(runs().map((run) => [run.event?.event, run.status])).toEqual(
      events.map((event) => [event, 'skipped_unavailable'])
    )
    for (const run of runs()) {
      expect(run.error).toContain(GITHUB_OUTSIDE_REASON)
      expect(run.error).toContain('sample-outsider is not')
    }
    // A resend of a refused event finds its skipped run and adds nothing.
    await deliver('pr_opened', {
      key: 'outside-pr_opened',
      actorId: OUTSIDER,
      subject: 'acme/web#7'
    })
    expect(runs()).toHaveLength(events.length)
  })

  it("starts the rule for the owner's and a member's pull requests, and never folds an outsider's push into their run", async () => {
    const { deliver, runs, sessions } = await setup([
      rule('opened', 'pr_opened'),
      rule('pushed', 'pr_pushed')
    ])
    // The owner's own pr_opened reaches only a from=me rule (upstream), so the owner pushes.
    expect(await deliver('pushed', { key: 'own-1', actorId: OWNER, subject: 'acme/web#1' })).toBe(
      true
    )
    expect(
      await deliver('opened', { key: 'member-2', actorId: MEMBER, subject: 'acme/web#2' })
    ).toBe(true)
    await vi.waitFor(() => expect(sessions.startConversation).toHaveBeenCalledTimes(2))
    // The member's run is unfinished; the outsider's push on that pull request does not reach it.
    expect(
      await deliver('pushed', { key: 'outside-3', actorId: OUTSIDER, subject: 'acme/web#2' })
    ).toBe(false)
    const all = runs()
    expect(all.map((run) => [run.event?.actorId, run.status.startsWith('skipped_')])).toEqual([
      [OWNER, false],
      [MEMBER, false],
      [OUTSIDER, true]
    ])
    expect(all[1]?.eventKeys ?? []).not.toContain('outside-3')
    expect(sessions.startConversation).toHaveBeenCalledTimes(2)
  })

  it("lets a rule whose from= names the outsider, or one following the outsider's pull request by subject=, take it", async () => {
    const { deliver, runs } = await setup([
      rule('opened', 'pr_opened', { from: [OUTSIDER] }),
      rule('passed', 'ci_passed', { subject: 'acme/web#9' })
    ])
    expect(
      await deliver('opened', { key: 'named-1', actorId: OUTSIDER, subject: 'acme/web#9' })
    ).toBe(true)
    expect(
      await deliver('passed', { key: 'passed-2', actorId: OUTSIDER, subject: 'acme/web#9' })
    ).toBe(true)
    expect(runs().filter((run) => run.status.startsWith('skipped_'))).toEqual([])
  })
})
