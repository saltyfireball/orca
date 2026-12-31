// BAD-2300 (FORK.md "Blackfish Cloud connector"): a rule on a GitHub event the host's cloud does not
// send is refused when it is saved, one saved before reads as not running, and one it sends is saved,
// goes out in the hello and starts. Over the real automation.create and bots.list on a real store and
// runtime, with the app's own connector client against the real connector Worker in workerd.
import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { wontFireNote } from '#shared/bot-event-sources'
import type { Bot } from '#shared/bot-types'
import { forkAutomationUnsent } from '#shared/fork/automation-unsent-events'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { parseAutomationEventTrigger } from '../../../cli/automations/automation-event-trigger-spec'
import { offeredEvents } from '../../../cli/automations/automation-offered-events'
import { watchPrCreateFlags } from '../../../cli/automations/automation-watch-pr'
import { seedBot, seedBotAutomation } from '../../automations/bot-automation.test-fixture'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { connectorTriggers, runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { BOT_LIST_METHOD } from '../../runtime/rpc/methods/bots/roster/bots-list'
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

const GITHUB_SECRET = 'github-webhook-secret-for-unsent-events'
const PULL = `${FIXTURE.repo.full_name}#7`

let worker: LocalWorker
let sources: FakeSources
let cloud: ConnectorCloud | undefined

beforeAll(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'fork-unsent-github-events-'))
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

it('refuses a rule nothing would start, shows a saved one as not running, and runs one it sends', async () => {
  await worker.admin('POST', '/admin/accounts', {
    id: 'acct_unsent',
    githubUserId: String(FIXTURE.installer.id)
  })
  const made = await worker.admin('POST', '/admin/hosts', {
    accountId: 'acct_unsent',
    name: 'desk'
  })
  await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated())
  const { key } = z.object({ key: z.string() }).parse(made.json)
  let provider: 'blackfish' | 'orca' = 'blackfish'
  installForkStablyCloudSource(() => ({
    forkCloudProvider: provider,
    forkCloudDomain: 'blackfish.example',
    forkBlackfishConnectorHostKey: key
  }))

  const store = await createStore()
  const bot = seedBot(store, { name: 'Tessera', github: {} })
  // Saved while the app still took it.
  const old = parseAutomationEventTrigger('github.deploy_finished')
  seedBotAutomation(store, bot, {}, { name: 'after deploy', on: [old], ...EVENT_ONLY_SCHEDULE })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Store is what the runtime is built on.
  const runtime = new OrcaRuntimeService(store as never)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...AUTOMATION_METHODS, BOT_LIST_METHOD]
  })
  const ask = (method: string, params?: unknown) =>
    dispatcher.dispatch(
      { id: `req-${method}`, authToken: 'tok', method, ...(params ? { params } : {}) },
      { caller: { kind: 'desktop' } }
    )
  const create = (name: string, spec: string) =>
    ask('automation.create', {
      name,
      prompt: 'NO_REPLY',
      agentId: bot.agent,
      bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' },
      workspaceMode: 'existing',
      ...EVENT_ONLY_SCHEDULE,
      on: [parseAutomationEventTrigger(spec)]
    })

  const runs: string[] = []
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.triggers = () => connectorTriggers(store.listAutomations())
  machine.runTrigger = (delivery) =>
    runTriggerDelivery(
      {
        automations: store.listAutomations(),
        bots: store.getBots(),
        webhook: () => false,
        run: async (_automationId, event) => runs.push(`${event.event} ${event.subject}`)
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
  runtime.parts.bots.setConnectorCloud(cloud)
  cloud.connect()
  await vi.waitFor(() => expect(cloud?.cloudFeatures()?.has('triggers.github2')).toBe(true), 20_000)

  for (const event of ['deploy_finished', 'security_alert']) {
    await expect(create(event, `github.${event}`)).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining(`doesn't send github.${event} yet`) }
    })
  }
  const listed = async () => {
    const answer = await ask('bots.list')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real bots.list answers with these.
    return (answer as unknown as { result: { bots: Bot[] } }).result.bots[0]!
  }
  const saved = store.listAutomations()
  expect(saved.map((automation) => automation.name)).toEqual(['after deploy'])
  const shown = await listed()
  expect(wontFireNote(shown, saved[0]!.on!)).toContain("doesn't send github.deploy_finished yet")
  expect(forkAutomationUnsent(saved[0]!, [shown])).toMatchObject({ scheduled: false })
  expect(offeredEvents('github', { ...shown, githubEvents2: true })).not.toContain(
    'deploy_finished'
  )
  const watch = watchPrCreateFlags(new Map([['pr', PULL]]), 0, false, ['pr_conflicted']).get('on')
  expect(watch).not.toContain('pr_conflicted')
  expect(watch).toContain('github.pr_merged')
  // The rest of a saved rule's automation still changes, and the rule stays.
  await expect(
    ask('automation.update', { id: saved[0]!.id, updates: { name: 'deploys', on: [old] } })
  ).resolves.toMatchObject({ ok: true })

  // Served: saved, listed, and one conflict starts it once.
  await expect(create('conflicts', `github.pr_conflicted subject=${PULL}`)).resolves.toMatchObject({
    ok: true
  })
  cloud.helloInputsChanged()
  sources.githubPulls[PULL] = { head: 'a'.repeat(40), base: 'b'.repeat(40), mergeable: [false] }
  const push = () =>
    postGitHub(worker.origin, GITHUB_SECRET, 'pull_request', {
      action: 'synchronize',
      installation: { id: FIXTURE.installationId },
      repository: FIXTURE.repo,
      sender: { ...FIXTURE.installer, type: 'User' },
      pull_request: { number: 7, html_url: `https://github.com/${FIXTURE.repo.full_name}/pull/7` }
    })
  await vi.waitFor(
    async () => {
      await push()
      expect(runs).toEqual([`pr_conflicted ${PULL}`])
    },
    { timeout: 20_000, interval: 3_000 }
  )

  // Orca Cloud sends all of them and lists none of the fork's features: nothing is refused there.
  provider = 'orca'
  await expect(create('orca deploys', 'github.deploy_finished')).resolves.toMatchObject({
    ok: true
  })
  expect(await listed()).not.toHaveProperty('githubUnsentEvents')
  // Why so long: a real Worker, and the cloud's first look at a pull request waits 2 seconds.
}, 90_000)
