// BAD-1889: the Blackfish connector Worker in workerd, end to end over HTTP: host keys and
// login service tokens, signed GitHub, Linear and Slack webhooks, per-host queues kept until acked,
// and one account's events never reaching another's hosts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  FIXTURE,
  githubInstallationCreated,
  githubIssueComment,
  linearIssueCreated,
  postGitHub,
  postLinear,
  postSlack,
  startConnectorWorker,
  type LocalWorker
} from './worker-harness'
import { helloBody, hostApi, rule } from './connector-client'

const GITHUB_SECRET = 'github-webhook-secret-for-tests-only'
const LINEAR_SECRET = 'linear-webhook-secret-for-tests-only'
const SLACK_SECRET = 'slack-signing-secret-for-tests-only'

let worker: LocalWorker
let signingKey: CryptoKey

beforeAll(async () => {
  const pair = await generateKeyPair('ES256')
  signingKey = pair.privateKey as CryptoKey
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256', use: 'sig' }
  worker = await startConnectorWorker({
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app',
    SLACK_SIGNING_SECRET: SLACK_SECRET,
    LOGIN_JWKS: JSON.stringify({ keys: [jwk] })
  })
})

afterAll(async () => {
  await worker?.stop()
})

async function keyedHost(accountId: string, githubUserId?: string): Promise<string> {
  expect((await worker.admin('POST', '/admin/accounts', { id: accountId, ...(githubUserId ? { githubUserId } : {}) })).status).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'laptop' })
  expect(made.status).toBe(200)
  return (made.json as { key: string }).key
}

function token(claims: Record<string, unknown>, audience = 'orca-connector') {
  return new SignJWT({ purpose: 'connector', ...claims })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setIssuer('https://login.example.test')
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(signingKey)
}

describe('host credentials', () => {
  it('refuses a missing, unknown or wrong-audience credential and takes a host key and a login token', async () => {
    const none = await fetch(`${worker.origin}/v1/connector/poll`, { method: 'POST', body: '{}' })
    expect(none.status).toBe(401)
    expect(await none.json()).toEqual({ error: 'invalid_token' })
    expect((await hostApi(worker.origin, 'bfk_not-a-real-key').call('PUT', '/v1/connector/hello', {})).status).toBe(401)
    const wrongAudience = await token({ sub: 'acct_x', mid: 'mid-aaaaaaaaaaaaaaaa', github_id: '1' }, 'something-else')
    expect((await hostApi(worker.origin, wrongAudience).call('PUT', '/v1/connector/hello', {})).status).toBe(401)

    const key = await keyedHost('acct_keyed')
    expect(await hostApi(worker.origin, key).hello([])).toBe(1)
    const jwt = await token({ sub: 'acct_jwt', mid: 'mid-bbbbbbbbbbbbbbbb', github_id: '31337' })
    expect(await hostApi(worker.origin, jwt).hello([])).toBe(1)
  })
})

describe('GitHub', () => {
  it('routes a signed @mention to the installer account hosts, once, and keeps it until acked', async () => {
    const key = await keyedHost('acct_github', String(FIXTURE.installer.id))
    const host = hostApi(worker.origin, key)
    // The app is installed by its owner; their account owns the installation from then on.
    expect((await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated())).status).toBe(200)
    let rev = await host.hello([rule('mention', 'github', 'mentioned', { in: [FIXTURE.repo.full_name] }), rule('other-repo', 'github', 'comment', { in: ['someone/else'] })])

    // A bad signature is refused before anything is read.
    const forged = await fetch(`${worker.origin}/webhooks/github`, {
      method: 'POST',
      headers: { 'x-github-event': 'issue_comment', 'x-github-delivery': 'd-forged', 'x-hub-signature-256': `sha256=${'0'.repeat(64)}` },
      body: JSON.stringify(githubIssueComment('@sample-app please look'))
    })
    expect(forged.status).toBe(401)

    const deliveryId = 'gh-delivery-1'
    const posted = await postGitHub(worker.origin, GITHUB_SECRET, 'issue_comment', githubIssueComment('Hey @sample-app can you check this?'), deliveryId)
    expect(posted.status).toBe(200)
    expect(await posted.json()).toEqual({ ok: true, queued: 1, hosts: 1 })
    // GitHub's retry of the same delivery routes nothing again.
    expect(await (await postGitHub(worker.origin, GITHUB_SECRET, 'issue_comment', githubIssueComment('Hey @sample-app can you check this?'), deliveryId)).json()).toEqual({ ok: true, duplicate: true })

    const first = await host.poll(rev)
    expect(first.body?.deliveries).toHaveLength(1)
    const delivery = first.body!.deliveries[0]!
    expect(delivery).toMatchObject({
      kind: 'trigger',
      triggerId: 'mention',
      automationId: 'auto-mention',
      botId: 'bot-1',
      conversation: { source: 'github', externalId: `${FIXTURE.installationId}:${FIXTURE.repo.id}:17` },
      event: {
        key: `${deliveryId}:mentioned`,
        actorId: String(FIXTURE.commenter.id),
        actor: FIXTURE.commenter.login,
        subject: `${FIXTURE.repo.full_name}#17`,
        text: 'Hey @sample-app can you check this?'
      }
    })

    // Handed out but never received: a new hello hands the same delivery out again.
    rev = await host.hello([rule('mention', 'github', 'mentioned')])
    const again = await host.poll(rev)
    expect(again.body?.deliveries.map((entry) => entry.deliveryId)).toEqual([delivery.deliveryId])

    // Received, not done: the first poll after the next hello lists it as unsettled.
    expect((await host.ack(rev, [{ deliveryId: delivery.deliveryId, step: 'received' }])).status).toBe(204)
    rev = await host.hello([rule('mention', 'github', 'mentioned')])
    const unsettled = await host.poll(rev)
    expect(unsettled.body?.unsettled).toEqual([{ deliveryId: delivery.deliveryId, conversation: delivery.conversation }])
    expect(unsettled.body?.deliveries).toEqual([])

    // Done: gone for good.
    expect((await host.ack(rev, [{ deliveryId: delivery.deliveryId, step: 'done', result: { outcome: 'accepted' } }])).status).toBe(204)
    rev = await host.hello([rule('mention', 'github', 'mentioned')])
    const after = await host.poll(rev)
    expect(after.body?.unsettled).toEqual([])
    expect(after.body?.deliveries).toEqual([])

    // An old hello's poll and acks are refused, so the desktop says hello again.
    expect((await host.poll(rev - 1)).status).toBe(409)
    expect((await host.ack(rev - 1, [{ deliveryId: 'x', step: 'received' }])).status).toBe(409)
  })

  it('wakes a held poll as soon as an event arrives', async () => {
    const jwt = await token({ sub: 'acct_held', mid: 'mid-cccccccccccccccc', github_id: '5550001' })
    const host = hostApi(worker.origin, jwt)
    const rev = await host.hello([rule('opened', 'github', 'issue_opened')])
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 5550099, account: { login: 'held-owner' } },
      sender: { id: 5550001, login: 'held-owner', type: 'User' }
    })
    const polling = host.poll(rev)
    await new Promise((resolve) => setTimeout(resolve, 200))
    await postGitHub(worker.origin, GITHUB_SECRET, 'issues', {
      action: 'opened',
      installation: { id: 5550099 },
      repository: { id: 5550100, full_name: 'held-owner/repo' },
      sender: { id: 5550002, login: 'someone', type: 'User' },
      issue: { number: 3, title: 'A new issue', body: 'Details', html_url: 'https://github.com/held-owner/repo/issues/3' }
    })
    const answered = await polling
    expect(answered.body?.deliveries.map((entry) => entry.triggerId)).toEqual(['opened'])
  })

  it('routes a redelivery of an event that arrived before its installer signed in (BAD-1926)', async () => {
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 5560099, account: { login: 'early-owner' } },
      sender: { id: 5560001, login: 'early-owner', type: 'User' }
    })
    const opened = {
      action: 'opened',
      installation: { id: 5560099 },
      repository: { id: 5560100, full_name: 'early-owner/repo' },
      sender: { id: 5560002, login: 'someone', type: 'User' },
      issue: { number: 4, title: 'Before sign-in', body: 'Details', html_url: 'https://github.com/early-owner/repo/issues/4' }
    }
    // Nobody hears the installation yet: answered, routed nowhere, and not remembered.
    expect(await (await postGitHub(worker.origin, GITHUB_SECRET, 'issues', opened, 'gh-early-1')).json()).toEqual({ ok: true, queued: 0, hosts: 0 })

    // The installer signs in; the same delivery id redelivered now reaches their host, once.
    const host = hostApi(worker.origin, await token({ sub: 'acct_early', mid: 'mid-dddddddddddddddd', github_id: '5560001' }))
    const rev = await host.hello([rule('opened', 'github', 'issue_opened')])
    expect(await (await postGitHub(worker.origin, GITHUB_SECRET, 'issues', opened, 'gh-early-1')).json()).toEqual({ ok: true, queued: 1, hosts: 1 })
    expect(await (await postGitHub(worker.origin, GITHUB_SECRET, 'issues', opened, 'gh-early-1')).json()).toEqual({ ok: true, duplicate: true })
    expect((await host.poll(rev)).body?.deliveries.map((entry) => entry.triggerId)).toEqual(['opened'])
  })
})

describe('GitHub CI (BAD-1941)', () => {
  it('starts a ci_failed rule saved under another provider on any failing run, named in its text, once per commit', async () => {
    const host = hostApi(worker.origin, await token({ sub: 'acct_ci', mid: 'mid-eeeeeeeeeeeeeeee', github_id: '5570001' }))
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 5570099, account: { login: 'ci-owner' } },
      sender: { id: 5570001, login: 'ci-owner', type: 'User' }
    })
    // Saved while the host used another cloud: the ref names that cloud's app installation, not this one.
    const rev = await host.hello([
      rule('sync-failed', 'github', 'ci_failed', { in: ['github:1234567:5570100'], textContains: 'nightly sync' }),
      rule('any-failed', 'github', 'ci_failed', { in: ['github:1234567:5570100'] })
    ])
    const run = (runId: number, sha: string, conclusion: string, pulls: number[] = []) => ({
      action: 'completed',
      installation: { id: 5570099 },
      repository: { id: 5570100, full_name: 'ci-owner/repo', private: true },
      sender: { id: 5570001, login: 'ci-owner', type: 'User' },
      workflow_run: {
        id: runId,
        name: 'Nightly sync',
        conclusion,
        head_sha: sha,
        head_repository: { id: 5570100 },
        html_url: `https://github.com/ci-owner/repo/actions/runs/${runId}`,
        pull_requests: pulls.map((number) => ({ number }))
      }
    })
    const shaA = 'a'.repeat(40)
    const shaB = 'b'.repeat(40)
    const posted = async (delivery: string, body: unknown) => await (await postGitHub(worker.origin, GITHUB_SECRET, 'workflow_run', body, delivery)).json()

    // A dispatched run with no pull request that fails starts both rules.
    expect(await posted('gh-ci-1', run(801, shaA, 'failure'))).toEqual({ ok: true, queued: 2, hosts: 1 })
    // Another failing run on the same commit, and a passing one, start nothing.
    expect(await posted('gh-ci-2', run(802, shaA, 'timed_out'))).toEqual({ ok: true, queued: 0, hosts: 1 })
    expect(await posted('gh-ci-3', run(803, shaB, 'success'))).toEqual({ ok: true, queued: 0, hosts: 1 })
    // A timed-out run on a pull request's commit counts, and a rule with no subject hears it once.
    expect(await posted('gh-ci-4', run(804, shaB, 'timed_out', [31, 32]))).toEqual({ ok: true, queued: 2, hosts: 1 })

    const deliveries = (await host.poll(rev)).body!.deliveries
    expect(deliveries.map((delivery) => [delivery.kind === 'trigger' && delivery.triggerId, delivery.kind === 'trigger' && delivery.event.text])).toEqual([
      ['sync-failed', 'Nightly sync: failure'],
      ['any-failed', 'Nightly sync: failure'],
      ['sync-failed', 'Nightly sync: timed_out'],
      ['any-failed', 'Nightly sync: timed_out']
    ])
  })

  it('fires ci_failed only for a failed or timed-out run of the repository own code, never an outside fork run (BAD-1960)', async () => {
    const host = hostApi(worker.origin, await token({ sub: 'acct_ci_fork', mid: 'mid-ffffffffffffffff', github_id: '5580001' }))
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 5580099, account: { login: 'fork-owner' } },
      sender: { id: 5580001, login: 'fork-owner', type: 'User' }
    })
    const rev = await host.hello([rule('pr-failed', 'github', 'ci_failed', { subject: 'github:5580099:5580100:7' }), rule('repo-failed', 'github', 'ci_failed')])
    const run = (runId: number, sha: string, conclusion: string, opts: { headRepo?: number; pulls?: number[]; sender?: number } = {}) => ({
      action: 'completed',
      installation: { id: 5580099 },
      repository: { id: 5580100, full_name: 'fork-owner/repo', private: false },
      sender: { id: opts.sender ?? 5580001, login: opts.sender ? 'someone-else' : 'fork-owner', type: 'User' },
      workflow_run: {
        id: runId,
        name: 'Tests',
        conclusion,
        head_sha: sha,
        head_repository: { id: opts.headRepo ?? 5580100 },
        html_url: `https://github.com/fork-owner/repo/actions/runs/${runId}`,
        pull_requests: (opts.pulls ?? []).map((number) => ({ number }))
      }
    })
    const posted = async (delivery: string, body: unknown) => await (await postGitHub(worker.origin, GITHUB_SECRET, 'workflow_run', body, delivery)).json()

    // A run waiting for approval and a cancelled one are not failures.
    expect(await posted('gh-fork-1', run(901, 'c'.repeat(40), 'action_required', { pulls: [7] }))).toEqual({ ok: true, queued: 0, hosts: 1 })
    expect(await posted('gh-fork-2', run(902, 'd'.repeat(40), 'cancelled', { pulls: [7] }))).toEqual({ ok: true, queued: 0, hosts: 1 })
    // An outsider's pull request from their fork: its run's head is another repository, so it fires nothing.
    expect(await posted('gh-fork-3', run(903, 'e'.repeat(40), 'failure', { headRepo: 7770001, sender: 7770002 }))).toEqual({ ok: true, queued: 0, hosts: 1 })
    expect(await posted('gh-fork-4', run(904, 'e'.repeat(40), 'failure', { headRepo: 7770001, pulls: [7], sender: 7770002 }))).toEqual({ ok: true, queued: 0, hosts: 1 })
    // The owner's own pull request still fires, on the pull request and the repository.
    expect(await posted('gh-fork-5', run(905, 'f'.repeat(40), 'failure', { pulls: [7] }))).toEqual({ ok: true, queued: 2, hosts: 1 })

    const deliveries = (await host.poll(rev)).body!.deliveries
    expect(deliveries.map((delivery) => delivery.kind === 'trigger' && [delivery.triggerId, delivery.event.text, delivery.event.fromOwner])).toEqual([
      ['pr-failed', 'Tests: failure', true],
      ['repo-failed', 'Tests: failure', true]
    ])
  })
})

describe('GitHub CI on an unmoved commit (BAD-2024)', () => {
  it('fires ci_failed for each failing scheduled or dispatched run on one commit, once per run, and once per commit for push runs', async () => {
    const host = hostApi(worker.origin, await token({ sub: 'acct_ci_sched', mid: 'mid-gggggggggggggggg', github_id: '5590001' }))
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 5590099, account: { login: 'sched-owner' } },
      sender: { id: 5590001, login: 'sched-owner', type: 'User' }
    })
    const rev = await host.hello([rule('sync-failed', 'github', 'ci_failed', { in: ['github:5590099:5590100'] })])
    const run = (runId: number, sha: string, event: string, attempt = 1) => ({
      action: 'completed',
      installation: { id: 5590099 },
      repository: { id: 5590100, full_name: 'sched-owner/repo', private: true },
      sender: { id: 5590001, login: 'sched-owner', type: 'User' },
      workflow_run: {
        id: runId,
        name: 'Upstream sync',
        event,
        run_attempt: attempt,
        conclusion: 'failure',
        head_sha: sha,
        head_repository: { id: 5590100 },
        html_url: `https://github.com/sched-owner/repo/actions/runs/${runId}`,
        pull_requests: []
      }
    })
    const sha = '1'.repeat(40)
    const posted = async (delivery: string, body: unknown) => await (await postGitHub(worker.origin, GITHUB_SECRET, 'workflow_run', body, delivery)).json()

    // A dispatched run fails, then a scheduled run on the same commit a day later: each fires.
    expect(await posted('gh-sched-1', run(1001, sha, 'workflow_dispatch'))).toEqual({ ok: true, queued: 1, hosts: 1 })
    expect(await posted('gh-sched-2', run(1002, sha, 'schedule'))).toEqual({ ok: true, queued: 1, hosts: 1 })
    // The same delivery again, and the same run sent under a new delivery id (a re-run attempt), fire nothing.
    expect(await posted('gh-sched-2', run(1002, sha, 'schedule'))).toEqual({ ok: true, duplicate: true })
    expect(await posted('gh-sched-3', run(1002, sha, 'schedule', 2))).toEqual({ ok: true, queued: 0, hosts: 1 })
    // Push runs keep BAD-1941's rule: the first failing one on a commit, not a second workflow's.
    const pushed = '2'.repeat(40)
    expect(await posted('gh-sched-4', run(1003, pushed, 'push'))).toEqual({ ok: true, queued: 1, hosts: 1 })
    expect(await posted('gh-sched-5', run(1004, pushed, 'push'))).toEqual({ ok: true, queued: 0, hosts: 1 })

    const deliveries = (await host.poll(rev)).body!.deliveries
    expect(deliveries.map((delivery) => delivery.kind === 'trigger' && [delivery.triggerId, delivery.event.url])).toEqual([
      ['sync-failed', 'https://github.com/sched-owner/repo/actions/runs/1001'],
      ['sync-failed', 'https://github.com/sched-owner/repo/actions/runs/1002'],
      ['sync-failed', 'https://github.com/sched-owner/repo/actions/runs/1003']
    ])
  })
})

describe('accounts are separate', () => {
  it('never hands one account an event from another account installation', async () => {
    const ownerKey = await keyedHost('acct_owner_a', '8800001')
    const strangerKey = await keyedHost('acct_stranger_b', '8800002')
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', {
      action: 'created',
      installation: { id: 8800099, account: { login: 'owner-a' } },
      sender: { id: 8800001, login: 'owner-a', type: 'User' }
    })
    const owner = hostApi(worker.origin, ownerKey)
    const stranger = hostApi(worker.origin, strangerKey)
    const ownerRev = await owner.hello([rule('any-comment', 'github', 'comment')])
    const strangerRev = await stranger.hello([rule('any-comment', 'github', 'comment')])
    await postGitHub(worker.origin, GITHUB_SECRET, 'issue_comment', {
      ...githubIssueComment('hello'),
      installation: { id: 8800099 },
      repository: { id: 8800100, full_name: 'owner-a/private-repo' }
    })
    expect((await owner.poll(ownerRev)).body?.deliveries).toHaveLength(1)
    expect((await stranger.poll(strangerRev)).body?.deliveries).toEqual([])
    const state = await stranger.call('GET', '/v1/connector/github/state')
    expect((state.json as { installations: unknown[] }).installations).toEqual([])
    const ownState = await owner.call('GET', '/v1/connector/github/state')
    expect((ownState.json as { installations: unknown[] }).installations).toEqual([{ installationId: '8800099', accountLogin: 'owner-a', repositories: null }])
  })
})

describe('Linear', () => {
  it('verifies the organization secret and the timestamp, and routes an issue to its rule', async () => {
    const key = await keyedHost('acct_linear')
    expect((await worker.admin('POST', '/admin/installations', { source: 'linear', workspaceId: FIXTURE.linearOrg, workspaceName: 'Sample', accountId: 'acct_linear', ownerUserId: 'linear-owner-1', webhookSecret: LINEAR_SECRET })).status).toBe(200)
    const host = hostApi(worker.origin, key)
    const rev = await host.hello([rule('created', 'linear', 'issue_created', { in: [FIXTURE.linearTeam.key] })])
    expect((await postLinear(worker.origin, 'not-the-secret-at-all', linearIssueCreated('Broken login'))).status).toBe(401)
    const stale = await postLinear(worker.origin, LINEAR_SECRET, { ...linearIssueCreated('Old'), webhookTimestamp: Date.now() - 60 * 60 * 1000 })
    expect(stale.status).toBe(401)
    expect((await postLinear(worker.origin, LINEAR_SECRET, linearIssueCreated('Broken login'), 'linear-delivery-1')).status).toBe(200)
    const polled = await host.poll(rev)
    expect(polled.body?.deliveries).toHaveLength(1)
    expect(polled.body?.deliveries[0]).toMatchObject({
      kind: 'trigger',
      triggerId: 'created',
      conversation: { source: 'linear', externalId: `${FIXTURE.linearOrg}:issue-fixture-5` },
      event: { key: 'linear-delivery-1:issue_created', actorId: 'linear-user-2', subject: 'SMP-5', place: 'Sample' }
    })
    const links = await host.call('GET', '/v1/connector/links')
    expect((links.json as { links: { source: string; userId: string }[] }).links).toMatchObject([{ source: 'linear', workspaceId: FIXTURE.linearOrg, userId: 'linear-owner-1' }])
  })
})

describe('Slack', () => {
  it('answers the URL check and routes an app mention', async () => {
    const challenge = await postSlack(worker.origin, SLACK_SECRET, { type: 'url_verification', challenge: 'abc123' })
    expect(await challenge.json()).toEqual({ challenge: 'abc123' })
    const forged = await fetch(`${worker.origin}/webhooks/slack`, {
      method: 'POST',
      headers: { 'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)), 'x-slack-signature': `v0=${'0'.repeat(64)}` },
      body: '{}'
    })
    expect(forged.status).toBe(401)
    const key = await keyedHost('acct_slack')
    await worker.admin('POST', '/admin/installations', { source: 'slack', workspaceId: FIXTURE.slackTeam, accountId: 'acct_slack', ownerUserId: 'UOWNER1' })
    const host = hostApi(worker.origin, key)
    const rev = await host.hello([rule('slack-mention', 'slack', 'mentioned')])
    await postSlack(worker.origin, SLACK_SECRET, {
      type: 'event_callback',
      team_id: FIXTURE.slackTeam,
      event_id: 'Ev0001',
      authorizations: [{ user_id: 'UAPPBOT' }],
      event: { type: 'app_mention', user: 'UPERSON2', text: '<@UAPPBOT> deploy please', channel: 'C0SAMPLE', ts: '1790000000.000100' }
    })
    const polled = await host.poll(rev)
    expect(polled.body?.deliveries[0]).toMatchObject({
      triggerId: 'slack-mention',
      conversation: { source: 'slack', externalId: `${FIXTURE.slackTeam}:C0SAMPLE:1790000000.000100` },
      event: { actorId: 'UPERSON2', text: '<@UAPPBOT> deploy please' }
    })
  })
})

describe('a deploy that changes the features', () => {
  it('asks a host polling under the older answer to say hello again (BAD-1929)', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'blackfish-connector-redeploy-'))
    try {
      // Before: no TOKEN_KEY, so no webhooks feature.
      const before = await startConnectorWorker({}, { stateDir })
      let key: string
      let rev: number
      try {
        expect((await before.admin('POST', '/admin/accounts', { id: 'acct_redeploy' })).status).toBe(200)
        key = ((await before.admin('POST', '/admin/hosts', { accountId: 'acct_redeploy', name: 'laptop' })).json as { key: string }).key
        const answer = await hostApi(before.origin, key).call('PUT', '/v1/connector/hello', helloBody([]))
        expect((answer.json as { features: string[] }).features).not.toContain('webhooks')
        rev = (answer.json as { helloRev: number }).helloRev
        expect((await hostApi(before.origin, key).poll(rev)).status).toBe(200)
      } finally {
        await before.stop()
      }
      // After: the same state under a Worker that takes webhooks.
      const after = await startConnectorWorker({ TOKEN_KEY: Buffer.alloc(32, 9).toString('base64url') }, { stateDir })
      try {
        const api = hostApi(after.origin, key)
        expect(await api.poll(rev)).toMatchObject({ status: 409, json: { error: 'hello_required' } })
        const again = await api.call('PUT', '/v1/connector/hello', helloBody([]))
        expect((again.json as { features: string[] }).features).toContain('webhooks')
        expect((await api.poll((again.json as { helloRev: number }).helloRev)).status).toBe(200)
      } finally {
        await after.stop()
      }
    } finally {
      rmSync(stateDir, { recursive: true, force: true })
    }
  })
})
