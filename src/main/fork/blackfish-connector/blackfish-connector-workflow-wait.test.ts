// BAD-1938 (FORK.md "Blackfish Cloud connector"): a GitHub run wait (`--on 'github.workflow_finished
// run=<link>'`) saves with Blackfish Cloud selected and fires when the run finishes. The app's real
// connector client, built with the provider set to Blackfish and a host key saved, looks the run's
// repo up through the real connector Worker in workerd (find, against a local stand-in for GitHub)
// with the same withPlaceRefs an automation save calls; the saved rule then goes out in the hello
// and a signed workflow_run webhook for that run starts its automation here. A name the cloud cannot
// find yet is refused in words that say what it lacks.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { connectorTriggers, runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { withPlaceRefs } from '../../automations/bot-automation-place-refs'
import { parseRunFilter } from '../../../cli/automations/automation-workflow-run-spec'
import type {
  AutomationEventTrigger,
  AutomationRunEvent
} from '../../../shared/automation-event-triggers'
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

const GITHUB_SECRET = 'github-webhook-secret-for-workflow-wait'
const NOT_CONFIGURED = { configured: false } as const
const RUN_ID = '880011223'
const RUN_LINK = `https://github.com/${FIXTURE.repo.full_name}/actions/runs/${RUN_ID}`

let worker: LocalWorker
let sources: FakeSources
let profile: string
let cloud: ConnectorCloud | null = null

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({
    ...sources.vars,
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app'
  })
  sources.setWorkerOrigin(worker.origin)
}, 120_000)

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

afterEach(() => {
  cloud?.signOutStarted()
  cloud = null
  installForkStablyCloudSource(() => undefined)
  if (profile) {
    rmSync(profile, { recursive: true, force: true })
  }
})

async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function workflowRun(runId: string) {
  return {
    action: 'completed',
    installation: { id: FIXTURE.installationId },
    repository: FIXTURE.repo,
    sender: { ...FIXTURE.installer, type: 'User' },
    workflow_run: {
      id: Number(runId),
      name: 'Release',
      conclusion: 'success',
      html_url: `https://github.com/${FIXTURE.repo.full_name}/actions/runs/${runId}`,
      pull_requests: []
    }
  }
}

it('saves a run wait named by its link and fires it when the run finishes', async () => {
  expect(
    (
      await worker.admin('POST', '/admin/accounts', {
        id: 'acct_workflow_wait',
        githubUserId: String(FIXTURE.installer.id)
      })
    ).status
  ).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', {
    accountId: 'acct_workflow_wait',
    name: 'desk'
  })
  const { key } = made.json as { key: string }
  expect(
    (await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated()))
      .status
  ).toBe(200)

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

  const automations: {
    id: string
    enabled: boolean
    once: boolean
    bot: { botId: string }
    missedRunGraceMinutes: number
    on: AutomationEventTrigger[]
  }[] = []
  const runs: { automationId: string; event: AutomationRunEvent }[] = []
  profile = mkdtempSync(join(tmpdir(), 'blackfish-connector-workflow-wait-'))
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.botList = [
    {
      id: 'bot-1',
      name: 'Reviewer',
      agent: 'claude',
      members: [],
      paused: false,
      handle: 'reviewer',
      sharedAppWorkspaces: [
        { source: 'github', workspaceId: String(FIXTURE.installationId), members: [] }
      ]
    }
  ]
  machine.triggers = () => connectorTriggers(automations as never)
  machine.runTrigger = (delivery) =>
    runTriggerDelivery(
      {
        automations: automations as never,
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
  expect(cloud.cloudFeatures()?.has('triggers.workflows')).toBe(true)
  const resolve = cloud.refResolver()
  expect(resolve).not.toBeNull()

  // What `--on 'github.workflow_finished run=<link>'` parses to, saved as an automation save does.
  const filter = parseRunFilter(
    `github.workflow_finished run=${RUN_LINK}`,
    'github.workflow_finished',
    RUN_LINK,
    undefined
  )
  const rule = {
    id: 'rule-run',
    source: 'github',
    event: 'workflow_finished',
    ...filter
  } as AutomationEventTrigger
  const saved = await withPlaceRefs(resolve, 'bot-1', { on: [rule] })
  expect(saved.on?.[0]).toMatchObject({
    in: [`github:${FIXTURE.installationId}:${FIXTURE.repo.id}`],
    run: RUN_ID
  })

  // A repo none of the account's installations reaches, and a Slack place, are refused in words.
  const unknown = { ...rule, in: ['someone-else/private-repo'] } as AutomationEventTrigger
  await expect(withPlaceRefs(resolve, 'bot-1', { on: [unknown] })).rejects.toThrow(
    /someone-else\/private-repo isn't among the repositories/
  )
  await expect(resolve!('bot-1', 'slack', 'place', '#general')).rejects.toThrow(
    /Blackfish Cloud finds only GitHub repositories so far/
  )

  automations.push({
    id: 'auto-run',
    enabled: true,
    once: true,
    bot: { botId: 'bot-1' },
    missedRunGraceMinutes: 60,
    on: saved.on!
  })
  cloud.helloInputsChanged()
  const hostId = (made.json as { hostId: string }).hostId
  let listed = 0
  for (let attempt = 0; attempt < 200 && listed !== 1; attempt++) {
    listed = (
      (await worker.admin('GET', `/admin/hosts/${encodeURIComponent(hostId)}/queue`)).json as {
        triggers: number
      }
    ).triggers
    if (listed !== 1) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  expect(listed).toBe(1)
  // Another run in the same repo finishing does not wake the wait; its own run does.
  const other = await postGitHub(
    worker.origin,
    GITHUB_SECRET,
    'workflow_run',
    workflowRun('880011999'),
    'wait-other-1'
  )
  expect(await other.json()).toMatchObject({ ok: true, queued: 0 })
  const finished = await postGitHub(
    worker.origin,
    GITHUB_SECRET,
    'workflow_run',
    workflowRun(RUN_ID),
    'wait-run-1'
  )
  expect(await finished.json()).toEqual({ ok: true, queued: 1, hosts: 1 })
  await until(() => runs.length >= 1)
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({
    automationId: 'auto-run',
    event: { triggerId: 'rule-run', source: 'github', event: 'workflow_finished' }
  })
}, 120_000)
