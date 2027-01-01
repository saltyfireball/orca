// BAD-2300: github.pr_conflicted end to end in workerd against a local stand-in for GitHub. GitHub sends
// no event for a conflict, so the Worker reads each followed pull request after a push, a merge or a
// base branch's CI, waits while GitHub works the answer out, and tells each rule once per conflict.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startFakeSources, type FakeSources } from './fake-sources'
import { hostApi, rule } from './connector-client'
import { postGitHub, startConnectorWorker, type LocalWorker } from './worker-harness'

const GITHUB_SECRET = 'github-webhook-secret-for-tests-only'
const INSTALLATION = 4243001
const REPO = { id: 7703001, full_name: 'merge-org/sample-repo', private: true }
const OWNER = { id: 9903001, login: 'merge-owner', type: 'User' }

let worker: LocalWorker
let sources: FakeSources
let counter = 0

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({ ...sources.vars, GITHUB_WEBHOOK_SECRET: GITHUB_SECRET })
})

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

async function keyedHost(accountId: string, githubUserId?: string) {
  await worker.admin('POST', '/admin/accounts', {
    id: accountId,
    ...(githubUserId ? { githubUserId } : {})
  })
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  return hostApi(worker.origin, (made.json as { key: string }).key)
}

const post = (event: string, body: Record<string, unknown>) =>
  postGitHub(
    worker.origin,
    GITHUB_SECRET,
    event,
    { installation: { id: INSTALLATION }, repository: REPO, sender: OWNER, ...body },
    `merge-${++counter}`
  )

const pull = (
  action: string,
  number: number,
  extra: Record<string, unknown> = {},
  changes?: Record<string, unknown>
) =>
  post('pull_request', {
    action,
    ...(changes ? { changes } : {}),
    pull_request: {
      number,
      html_url: `https://github.com/${REPO.full_name}/pull/${number}`,
      ...extra
    }
  })

const reads = (number: number) =>
  sources.calls.filter((call) => call.path.endsWith(`/pulls/${number}`)).length

async function until(done: () => boolean): Promise<void> {
  const end = Date.now() + 20_000
  while (!done() && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  expect(done()).toBe(true)
}

it('tells a followed pull request of a conflict once, and again only after it merged cleanly', async () => {
  await post('installation', {
    action: 'created',
    installation: { id: INSTALLATION, account: { login: 'merge-org' } }
  })
  const host = await keyedHost('acct_merge', String(OWNER.id))
  const stranger = await keyedHost('acct_stranger')
  const follow = [
    rule('by-name', 'github', 'pr_conflicted', { subject: 'Merge-Org/sample-repo#7' }),
    rule('by-ref', 'github', 'pr_conflicted', { subject: `github:1:${REPO.id}:7` }),
    rule('other', 'github', 'pr_conflicted', { subject: `${REPO.full_name}#8` })
  ]
  const hello = await host.call('PUT', '/v1/connector/hello', {
    v: 1,
    contract: 1,
    hostName: 'desk',
    platform: 'linux',
    runtime: 'desktop',
    orcaVersion: '1.0.0',
    agents: [],
    projects: [],
    promptKinds: [],
    features: ['trigger'],
    sources: ['github'],
    triggers: follow,
    triggersTruncated: false
  })
  const { helloRev: rev, features } = hello.json as { helloRev: number; features: string[] }
  expect(features).toContain('triggers.pr_conflicted')
  // Not sent, so not listed: the app refuses a rule on them.
  expect(features).not.toContain('triggers.deploy_finished')
  expect(features).not.toContain('triggers.security_alert')
  const strangerRev = await stranger.hello(follow)

  const seen: { triggerId: string; subject?: string; url?: string }[] = []
  const take = async () => {
    for (const delivery of (await host.poll(rev)).body!.deliveries) {
      if (delivery.kind !== 'trigger') {
        continue
      }
      seen.push({
        triggerId: delivery.triggerId,
        subject: delivery.event.subject,
        url: delivery.event.url
      })
      await host.ack(rev, [
        { deliveryId: delivery.deliveryId, step: 'done', result: { outcome: 'accepted' } }
      ])
    }
  }

  // A push: GitHub is still working it out on the first read, and says it conflicts on the second.
  const seven = { head: 'a'.repeat(40), base: 'b'.repeat(40), mergeable: [null, false] }
  sources.githubPulls[`${REPO.full_name}#7`] = seven
  sources.githubPulls[`${REPO.full_name}#8`] = {
    head: 'c'.repeat(40),
    base: 'b'.repeat(40),
    mergeable: [true]
  }
  await pull('synchronize', 7)
  await until(() => reads(7) === 2)
  await take()
  const conflict = {
    subject: `${REPO.full_name}#7`,
    url: `https://github.com/${REPO.full_name}/pull/7`
  }
  expect(seen).toEqual([
    { triggerId: 'by-name', ...conflict },
    { triggerId: 'by-ref', ...conflict }
  ])
  expect(reads(8)).toBe(0)

  // A merge into the base reads every followed one; the same conflict with a new base says nothing.
  seven.base = 'd'.repeat(40)
  await pull('closed', 5, { merged: true })
  await until(() => reads(7) === 3 && reads(8) === 1)
  await take()
  expect(seen).toHaveLength(2)

  // Resolved, then a direct push to the base (its CI) conflicts again: told again.
  seven.head = 'e'.repeat(40)
  seven.mergeable = [true]
  await pull('synchronize', 7)
  await until(() => reads(7) === 4)
  seven.mergeable = [false]
  await post('workflow_run', {
    action: 'completed',
    workflow_run: {
      id: 99001,
      name: 'Tests',
      event: 'push',
      conclusion: 'success',
      head_repository: { id: REPO.id },
      html_url: `https://github.com/${REPO.full_name}/actions/runs/99001`,
      pull_requests: []
    }
  })
  await until(() => reads(7) === 5)
  await take()
  expect(seen.slice(2)).toEqual([
    { triggerId: 'by-name', ...conflict },
    { triggerId: 'by-ref', ...conflict }
  ])

  // BAD-2367: a changed title asks nothing; a move to a base it merges into is read and says nothing;
  // a move to one it conflicts with is told once to each rule.
  const readsOfEight = reads(8)
  await pull('edited', 8, {}, { title: { from: 'Old title' } })
  const moved = { base: { ref: { from: 'main' }, sha: { from: seven.base } } }
  seven.base = 'f'.repeat(40)
  seven.mergeable = [true]
  await pull('edited', 7, {}, moved)
  await until(() => reads(7) === 6)
  await take()
  expect(seen).toHaveLength(4)
  seven.base = '1'.repeat(40)
  seven.mergeable = [false]
  await pull('edited', 7, {}, moved)
  await until(() => reads(7) === 7)
  await take()
  expect(seen.slice(4)).toEqual([
    { triggerId: 'by-name', ...conflict },
    { triggerId: 'by-ref', ...conflict }
  ])
  expect(reads(8)).toBe(readsOfEight)

  // An account that does not reach the repository never hears of it.
  expect((await stranger.poll(strangerRev)).body!.deliveries).toEqual([])
}, 90_000)
