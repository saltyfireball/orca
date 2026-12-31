// BAD-2330 (FORK.md "Blackfish Cloud connector"): automations whose --on text is the same share a rule
// id, and each of them still starts, once per event. The real rule parser, store, automation service and
// connector client against the real connector Worker in workerd.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { parseAutomationEventTrigger } from '../../../cli/automations/automation-event-trigger-spec'
import { AutomationService } from '../../automations/automation-service'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import {
  fakeResults,
  fakeSessions,
  seedBot,
  seedBotAutomation
} from '../../automations/bot-automation.test-fixture'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { connectorTriggers, runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkConnectorCloudAccess } from './blackfish-connector-access'
import {
  FIXTURE,
  githubInstallationCreated,
  postGitHub,
  startConnectorWorker,
  type LocalWorker
} from '../../../../cloud/apps/blackfish-connector/test/worker-harness'
import {
  startFakeSources,
  type FakeSources
} from '../../../../cloud/apps/blackfish-connector/test/fake-sources'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../telemetry/client', () => ({
  track: vi.fn(),
  recordDailyFeatureInteraction: vi.fn()
}))

const GITHUB_SECRET = 'github-webhook-secret-for-same-rule-text'

let worker: LocalWorker
let sources: FakeSources
let cloud: ConnectorCloud | undefined

beforeAll(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-same-rule-text-'))
  sources = await startFakeSources()
  worker = await startConnectorWorker({ ...sources.vars, GITHUB_WEBHOOK_SECRET: GITHUB_SECRET })
}, 120_000)

afterAll(async () => {
  cloud?.signOutStarted()
  installForkStablyCloudSource(() => undefined)
  await closeTestStores()
  await worker?.stop()
  await sources?.stop()
  removeTreeSync(testState.dir)
})

it('starts every automation that has the rule, once per event, and the rest when one stops', async () => {
  await worker.admin('POST', '/admin/accounts', {
    id: 'acct_same_rule',
    githubUserId: String(FIXTURE.installer.id)
  })
  const made = await worker.admin('POST', '/admin/hosts', {
    accountId: 'acct_same_rule',
    name: 'desk'
  })
  const { key, hostId } = z.object({ key: z.string(), hostId: z.string() }).parse(made.json)
  await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated())
  installForkStablyCloudSource(() => ({
    forkCloudProvider: 'blackfish',
    forkCloudDomain: 'blackfish.example',
    forkBlackfishConnectorHostKey: key
  }))

  const store = await createStore()
  const one = seedBot(store, { id: 'bot-one', name: 'Tessera', github: {} })
  const two = seedBot(store, { id: 'bot-two', name: 'Quillon', github: {} })
  const seed = (bot: typeof one, name: string) =>
    seedBotAutomation(
      store,
      bot,
      {},
      {
        name,
        on: [parseAutomationEventTrigger('github.issue_opened')],
        ...EVENT_ONLY_SCHEDULE
      }
    )
  const first = seed(one, 'first')
  const second = seed(one, 'second')
  const other = seed(two, 'other')
  expect(new Set([first, second, other].map(({ on }) => on![0]!.id)).size).toBe(1)

  const service = new AutomationService(store, {
    botDispatcher: createBotAutomationDispatcher(
      fakeSessions(),
      fakeResults().results,
      undefined,
      () => BOT_WORK_CHOICE_DEFAULTS
    )
  })
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.triggers = () => connectorTriggers(store.listAutomations())
  machine.runTrigger = (delivery) =>
    runTriggerDelivery(
      {
        automations: store.listAutomations(),
        bots: store.getBots(),
        webhook: () => false,
        run: (automationId, event) => service.runForEvent(automationId, event)
      },
      delivery
    )
  cloud = new ConnectorCloud({
    userDataPath: testState.dir,
    machine,
    isFenced: () => false,
    fetchImpl: globalThis.fetch,
    ...forkConnectorCloudAccess(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `configured` is read when Orca's own cloud is off.
      { configured: false } as never,
      '/unused',
      { ORCA_CONNECTOR_URL: worker.origin },
      false
    )!
  })
  cloud.connect()

  const queue = async () =>
    z
      .object({ triggers: z.number(), deliveries: z.number() })
      .parse((await worker.admin('GET', `/admin/hosts/${encodeURIComponent(hostId)}/queue`)).json)
  const listed = (rules: number) =>
    vi.waitFor(async () => expect((await queue()).triggers).toBe(rules), 20_000)
  const opened = async (number: number) => {
    const answer = await postGitHub(
      worker.origin,
      GITHUB_SECRET,
      'issues',
      {
        action: 'opened',
        installation: { id: FIXTURE.installationId },
        repository: FIXTURE.repo,
        sender: { id: 9900777, login: 'somebody-else', type: 'User' },
        issue: {
          number,
          title: 'A sample issue',
          body: 'Nothing to see.',
          html_url: `https://github.com/${FIXTURE.repo.full_name}/issues/${number}`,
          user: { id: 9900777, login: 'somebody-else', type: 'User' }
        }
      },
      `same-rule-${number}`
    )
    const body: unknown = await answer.json()
    await vi.waitFor(async () => expect((await queue()).deliveries).toBe(0), 20_000)
    return body
  }
  const runs = (automation: { id: string }) =>
    store.listAutomationRuns(automation.id).filter((run) => run.trigger === 'event').length

  await listed(3)
  expect(await opened(11)).toMatchObject({ queued: 3 })
  expect([first, second, other].map(runs)).toEqual([1, 1, 1])
  // GitHub sends the same delivery again.
  expect(await opened(11)).toMatchObject({ duplicate: true })
  expect([first, second, other].map(runs)).toEqual([1, 1, 1])

  store.updateAutomation(first.id, { enabled: false })
  cloud.helloInputsChanged()
  await listed(2)
  expect(await opened(12)).toMatchObject({ queued: 2 })
  expect([first, second, other].map(runs)).toEqual([1, 2, 2])

  store.deleteAutomation(second.id)
  cloud.helloInputsChanged()
  await listed(1)
  expect(await opened(13)).toMatchObject({ queued: 1 })
  expect([first, other].map(runs)).toEqual([1, 3])
  service.stop()
  // Why so long: a real Worker, asked over several held polls.
}, 90_000)
