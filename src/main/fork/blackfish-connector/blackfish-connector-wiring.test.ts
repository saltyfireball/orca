// BAD-1889 (FORK.md "Blackfish Cloud connector"): the real desktop connector client, built the way the
// app builds it with the provider set to Blackfish and a host key saved, talking to the real
// connector Worker running locally in workerd. A signed GitHub @mention and a signed Linear issue
// posted to the Worker each start their bot automation here, and the Worker is told each is done.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { connectorTriggers, runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import { installForkStablyCloudSource } from '../stably-cloud/stably-cloud-source'
import { forkConnectorCloudAccess } from './blackfish-connector-access'
import {
  FIXTURE,
  githubInstallationCreated,
  githubIssueComment,
  linearIssueCreated,
  postGitHub,
  postLinear,
  startConnectorWorker,
  type LocalWorker
} from '../../../../cloud/apps/blackfish-connector/test/worker-harness'

const GITHUB_SECRET = 'github-webhook-secret-for-wiring-test'
const LINEAR_SECRET = 'linear-webhook-secret-for-wiring-test'
const NOT_CONFIGURED = { configured: false } as const

let worker: LocalWorker
let profile: string
let cloud: ConnectorCloud | null = null

beforeAll(async () => {
  worker = await startConnectorWorker({
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app'
  })
}, 120_000)

afterAll(async () => {
  await worker?.stop()
})

afterEach(() => {
  cloud?.signOutStarted()
  cloud = null
  installForkStablyCloudSource(() => undefined)
  if (profile) {
    rmSync(profile, { recursive: true, force: true })
  }
})

// Two bot automations: one on an @mention in a GitHub repo, one on a new issue in a Linear team.
const AUTOMATIONS = [
  {
    id: 'auto-gh',
    enabled: true,
    bot: { botId: 'bot-1' },
    missedRunGraceMinutes: 60,
    on: [{ id: 'rule-gh', source: 'github', event: 'mentioned', in: [FIXTURE.repo.full_name] }]
  },
  {
    id: 'auto-linear',
    enabled: true,
    bot: { botId: 'bot-1' },
    missedRunGraceMinutes: 60,
    on: [
      { id: 'rule-linear', source: 'linear', event: 'issue_created', in: [FIXTURE.linearTeam.key] }
    ]
  }
] as unknown as Parameters<typeof connectorTriggers>[0] &
  Parameters<typeof runTriggerDelivery>[0]['automations']

async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

it('wakes bot automations from a signed GitHub @mention and a signed Linear issue', async () => {
  // The operator makes the account, a key for this host, and links the Linear organization.
  expect(
    (
      await worker.admin('POST', '/admin/accounts', {
        id: 'acct_wiring',
        githubUserId: String(FIXTURE.installer.id)
      })
    ).status
  ).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', {
    accountId: 'acct_wiring',
    name: 'desk'
  })
  const { key } = made.json as { key: string }
  expect(
    (
      await worker.admin('POST', '/admin/installations', {
        source: 'linear',
        workspaceId: FIXTURE.linearOrg,
        accountId: 'acct_wiring',
        webhookSecret: LINEAR_SECRET
      })
    ).status
  ).toBe(200)
  // The installer adds the GitHub App; GitHub tells the Worker.
  expect(
    (await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated()))
      .status
  ).toBe(200)

  // The app's settings: provider Blackfish and the key. No Orca sign-in is configured at all.
  installForkStablyCloudSource(() => ({
    forkCloudProvider: 'blackfish',
    forkCloudDomain: 'blackfish.example',
    forkBlackfishConnectorHostKey: key
  }))
  const access = forkConnectorCloudAccess(
    NOT_CONFIGURED as never,
    '/unused',
    { ORCA_CONNECTOR_URL: worker.origin },
    false
  )
  expect(access?.origin).toBe(worker.origin)

  profile = mkdtempSync(join(tmpdir(), 'blackfish-connector-wiring-'))
  const runs: { automationId: string; event: AutomationRunEvent }[] = []
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.triggers = () => connectorTriggers(AUTOMATIONS)
  machine.runTrigger = (delivery) =>
    runTriggerDelivery(
      {
        automations: AUTOMATIONS,
        bots: [{ id: 'bot-1' }],
        webhook: () => false,
        run: async (automationId, event) => {
          runs.push({ automationId, event })
          return true
        }
      },
      delivery
    )
  cloud = new ConnectorCloud({
    userDataPath: profile,
    machine,
    isFenced: () => false,
    fetchImpl: globalThis.fetch,
    ...access!
  })
  cloud.connect()
  await until(() => cloud?.cloudFeatures() !== null && cloud?.cloudFeatures() !== undefined)
  expect(cloud.cloudFeatures()?.has('triggers.people')).toBe(true)

  const github = await postGitHub(
    worker.origin,
    GITHUB_SECRET,
    'issue_comment',
    githubIssueComment('Could @sample-app take a look?'),
    'wiring-gh-1'
  )
  expect(await github.json()).toEqual({ ok: true, queued: 1, hosts: 1 })
  const linear = await postLinear(
    worker.origin,
    LINEAR_SECRET,
    linearIssueCreated('Checkout fails'),
    'wiring-linear-1'
  )
  expect(await linear.json()).toEqual({ ok: true, queued: 1, hosts: 1 })

  await until(() => runs.length >= 2)
  expect(runs.map((run) => run.automationId).sort()).toEqual(['auto-gh', 'auto-linear'])
  expect(runs.find((run) => run.automationId === 'auto-gh')?.event).toMatchObject({
    triggerId: 'rule-gh',
    source: 'github',
    event: 'mentioned',
    key: 'wiring-gh-1:mentioned',
    actorId: String(FIXTURE.commenter.id),
    subject: `${FIXTURE.repo.full_name}#17`,
    text: 'Could @sample-app take a look?'
  })
  expect(runs.find((run) => run.automationId === 'auto-linear')?.event).toMatchObject({
    triggerId: 'rule-linear',
    source: 'linear',
    event: 'issue_created',
    key: 'wiring-linear-1:issue_created',
    subject: 'SMP-5'
  })

  // The client told the Worker both are done, so nothing is left in the host's queue.
  const hostId = (made.json as { hostId: string }).hostId
  let pending: { deliveries: number } = { deliveries: -1 }
  await until(() => pending.deliveries === 0, 10_000)
  for (let attempt = 0; attempt < 100 && pending.deliveries !== 0; attempt++) {
    pending = (await worker.admin('GET', `/admin/hosts/${encodeURIComponent(hostId)}/queue`))
      .json as { deliveries: number }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  expect(pending.deliveries).toBe(0)
}, 120_000)
