// BAD-1960 (FORK.md "Blackfish Cloud connector", CI failures): a github.ci_failed rule starts its
// automation only for a failed run the bot's owner or someone on its GitHub Who can ask started. The
// app's real connector client, with the provider set to Blackfish and a host key saved, says hello to
// the real connector Worker in workerd; signed workflow_run webhooks then go through the Worker's
// ingress and queue, and the client's poll hands each delivery to runTriggerDelivery as the app does.
// A failed run on the repository's own code that a collaborator off Who can ask started is delivered
// by the cloud but starts nothing here; an outsider's fork run is not even queued; a cancelled or
// action_required run is no failure; the owner's and a member's failed runs each start the rule.
// BAD-2024: a dispatched and later a scheduled run failing on the same commit each start it again,
// while a re-delivery of one run, or the same run under a new delivery, starts nothing more.
// BAD-2031: each failure's delivery names its workflow and commit, and says when a dispatch started
// the run, so the host can count a rule's starts on one workflow and commit.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { connectorTriggers, runTriggerDelivery } from '../../connector-cloud/connector-triggers'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import type {
  AutomationEventTrigger,
  AutomationRunEvent
} from '../../../shared/automation-event-triggers'
import type { BotMember } from '../../../shared/bot-types'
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

const GITHUB_SECRET = 'github-webhook-secret-for-ci-failed'
const NOT_CONFIGURED = { configured: false } as const
const MEMBER = { id: 9900202, login: 'sample-member' }
const COLLABORATOR = { id: 9900303, login: 'sample-collaborator' }
const OUTSIDER = { id: 9900404, login: 'sample-outsider' }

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

function failedRun(
  runId: number,
  sha: string,
  sender: { id: number; login: string },
  opts: { conclusion?: string; headRepo?: number; pulls?: number[]; event?: string } = {}
) {
  return {
    action: 'completed',
    installation: { id: FIXTURE.installationId },
    repository: FIXTURE.repo,
    sender: { ...sender, type: 'User' },
    workflow_run: {
      id: runId,
      name: 'Tests',
      workflow_id: 55,
      ...(opts.event ? { event: opts.event } : {}),
      conclusion: opts.conclusion ?? 'failure',
      head_sha: sha.repeat(40),
      head_branch: 'main',
      head_repository: { id: opts.headRepo ?? FIXTURE.repo.id },
      html_url: `https://github.com/${FIXTURE.repo.full_name}/actions/runs/${runId}`,
      pull_requests: (opts.pulls ?? []).map((number) => ({ number }))
    }
  }
}

it('starts a ci_failed rule for the owner and a member, never for anyone else', async () => {
  expect(
    (
      await worker.admin('POST', '/admin/accounts', {
        id: 'acct_ci_failed',
        githubUserId: String(FIXTURE.installer.id)
      })
    ).status
  ).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', {
    accountId: 'acct_ci_failed',
    name: 'desk'
  })
  const { key, hostId } = made.json as { key: string; hostId: string }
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

  const rule = {
    id: 'rule-ci',
    source: 'github',
    event: 'ci_failed',
    in: [`github:${FIXTURE.installationId}:${FIXTURE.repo.id}`]
  } as AutomationEventTrigger
  const automations = [
    {
      id: 'auto-ci',
      enabled: true,
      bot: { botId: 'bot-1' },
      missedRunGraceMinutes: 60,
      on: [rule]
    }
  ]
  const members: BotMember[] = [
    { id: String(MEMBER.id), name: MEMBER.login, source: 'github' },
    // The same id on another service is not a GitHub member.
    { id: String(COLLABORATOR.id), name: 'slack-namesake', source: 'slack' }
  ]
  const runs: AutomationRunEvent[] = []
  const handed: string[] = []
  const delivered: { url?: string; ci?: unknown }[] = []
  profile = mkdtempSync(join(tmpdir(), 'blackfish-connector-ci-failed-'))
  const seam = fakeSeam()
  const machine = fakeMachine(() => seam)
  machine.botList = [
    {
      id: 'bot-1',
      name: 'Fixer',
      agent: 'claude',
      members: [],
      paused: false,
      handle: 'fixer',
      sharedAppWorkspaces: [
        { source: 'github', workspaceId: String(FIXTURE.installationId), members: [] }
      ]
    }
  ]
  machine.triggers = () => connectorTriggers(automations as never)
  machine.runTrigger = async (delivery) => {
    handed.push(delivery.event.actorId)
    delivered.push(delivery.event)
    return runTriggerDelivery(
      {
        automations: automations as never,
        bots: [{ id: 'bot-1', members }],
        webhook: () => false,
        run: async (_automationId, event) => {
          runs.push(event)
          return true
        }
      },
      delivery
    )
  }
  cloud = new ConnectorCloud({
    userDataPath: profile,
    machine,
    isFenced: () => false,
    fetchImpl: globalThis.fetch,
    ...access!
  })
  cloud.connect()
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
  const post = async (delivery: string, body: unknown) =>
    await (await postGitHub(worker.origin, GITHUB_SECRET, 'workflow_run', body, delivery)).json()

  // Not failures: a run waiting for approval and a cancelled one.
  expect(
    await post('ci-1', failedRun(701, 'a', FIXTURE.installer, { conclusion: 'action_required' }))
  ).toMatchObject({ queued: 0 })
  expect(
    await post('ci-2', failedRun(702, 'b', FIXTURE.installer, { conclusion: 'cancelled' }))
  ).toMatchObject({ queued: 0 })
  // An outsider's pull request from their fork is not queued at all.
  expect(
    await post('ci-3', failedRun(703, 'c', OUTSIDER, { headRepo: 7700999, pulls: [5] }))
  ).toMatchObject({ queued: 0 })
  // A collaborator off Who can ask: the cloud delivers it, and nothing starts here.
  expect(await post('ci-4', failedRun(704, 'd', COLLABORATOR))).toMatchObject({ queued: 1 })
  await until(() => handed.length >= 1)
  // The owner's failed run and a member's each start the rule.
  expect(await post('ci-5', failedRun(705, 'e', FIXTURE.installer))).toMatchObject({ queued: 1 })
  expect(await post('ci-6', failedRun(706, 'f', MEMBER))).toMatchObject({ queued: 1 })
  await until(() => handed.length >= 3 && runs.length >= 2)

  expect(runs.map((event) => [event.event, event.actorId, event.fromOwner, event.text])).toEqual([
    ['ci_failed', String(FIXTURE.installer.id), true, 'Tests: failure'],
    ['ci_failed', String(MEMBER.id), undefined, 'Tests: failure']
  ])
  expect(handed).toEqual([String(COLLABORATOR.id), String(FIXTURE.installer.id), String(MEMBER.id)])

  // BAD-2024: main has not moved, so a dispatched run and the next day's scheduled run fail on one
  // commit. Each starts the rule; the scheduled run delivered again, or again under a new delivery
  // id, does not.
  expect(
    await post('ci-7', failedRun(707, '9', FIXTURE.installer, { event: 'workflow_dispatch' }))
  ).toMatchObject({ queued: 1 })
  expect(
    await post('ci-8', failedRun(708, '9', FIXTURE.installer, { event: 'schedule' }))
  ).toMatchObject({ queued: 1 })
  expect(
    await post('ci-8', failedRun(708, '9', FIXTURE.installer, { event: 'schedule' }))
  ).toMatchObject({ duplicate: true })
  expect(
    await post('ci-9', failedRun(708, '9', FIXTURE.installer, { event: 'schedule' }))
  ).toMatchObject({ queued: 0 })
  await until(() => runs.length >= 4)
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(runs.slice(2).map((event) => [event.event, event.url])).toEqual([
    ['ci_failed', `https://github.com/${FIXTURE.repo.full_name}/actions/runs/707`],
    ['ci_failed', `https://github.com/${FIXTURE.repo.full_name}/actions/runs/708`]
  ])
  const ciOf = (runId: number) =>
    delivered.find((event) => event.url?.endsWith(`/actions/runs/${runId}`) === true)?.ci
  const repoId = String(FIXTURE.repo.id)
  // BAD-2052: with the run's branch.
  const headBranch = 'main'
  expect(ciOf(707)).toEqual({
    repoId,
    workflowId: '55',
    headSha: '9'.repeat(40),
    headBranch,
    dispatched: true
  })
  expect(ciOf(708)).toEqual({ repoId, workflowId: '55', headSha: '9'.repeat(40), headBranch })
  // The run's own event never carries them.
  expect(runs.every((event) => !('ci' in event))).toBe(true)
}, 120_000)
