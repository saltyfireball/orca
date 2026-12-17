// BAD-1896: the remaining connector routes, in workerd end to end over HTTP against the local
// stand-in for GitHub, Linear and Slack: access requests, member lookups, turn state, the actions
// route, a bot's own posts, item asks (and a card's button press) and cloud-hosted webhooks. Made-up
// people, workspaces and secrets only.
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ConnectorAccessRequestListSchema, ConnectorAccessRequestSchema } from '../../../packages/connector-contract/src/access-request-messages'
import { ConnectorActionResponseSchema } from '../../../packages/connector-contract/src/action-messages'
import { ConnectorItemAskSyncResponseSchema } from '../../../packages/connector-contract/src/item-ask-messages'
import { ConnectorDeliverySchema } from '../../../packages/connector-contract/src/delivery-messages'
import { WebhookCallsSchema, WebhookViewSchema } from '../../../packages/connector-contract/src/webhook-routes'
import { WebhookEnvelopeSchema } from '../../../packages/connector-contract/src/webhook-envelope'
import { browse, startFakeSources, type FakeSources } from './fake-sources'
import { FIXTURE, githubInstallationCreated, postGitHub, postLinear, postSlack, startConnectorWorker, type LocalWorker } from './worker-harness'
import { helloBody, hostApi } from './connector-client'

const GITHUB_SECRET = 'github-webhook-secret-for-route-tests'
const LINEAR_SECRET = 'linear-webhook-secret-for-route-tests'
const SLACK_SECRET = 'slack-signing-secret-for-route-tests'

let worker: LocalWorker
let sources: FakeSources

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({ ...sources.vars, GITHUB_WEBHOOK_SECRET: GITHUB_SECRET, GITHUB_APP_SLUG: 'sample-app', SLACK_SIGNING_SECRET: SLACK_SECRET })
  sources.setWorkerOrigin(worker.origin)
})

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

let counter = 0
async function keyedHost(accountId = `acct_r${++counter}`, githubUserId?: string) {
  expect((await worker.admin('POST', '/admin/accounts', { id: accountId, ...(githubUserId ? { githubUserId } : {}) })).status).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  const { key, hostId } = made.json as { key: string; hostId: string }
  return { accountId, hostId, api: hostApi(worker.origin, key) }
}

function bot(rows: unknown[], extra: Record<string, unknown> = {}) {
  return { id: 'bot-1', name: 'Reviewer', agent: 'claude', members: [], paused: false, handle: 'reviewer', sharedAppWorkspaces: rows, ...extra }
}

async function hello(api: ReturnType<typeof hostApi>, bots: unknown[], features = ['trigger', 'reply'], triggers: unknown[] = []) {
  const answer = await api.call('PUT', '/v1/connector/hello', { ...helloBody(triggers, features), bots })
  expect(answer.status).toBe(200)
  return answer.json as { helloRev: number; features: string[]; webhookTombstones?: string[] }
}

async function pollUntil(api: ReturnType<typeof hostApi>, rev: number, count = 1) {
  const got: Record<string, unknown>[] = []
  for (let attempt = 0; attempt < 10 && got.length < count; attempt++) {
    const polled = await api.poll(rev)
    expect(polled.status).toBe(200)
    got.push(...(polled.body!.deliveries as unknown as Record<string, unknown>[]))
  }
  return got
}

async function slackTeam(accountId: string, teamId: string, ownerUserId: string) {
  expect((await worker.admin('POST', '/admin/installations', { source: 'slack', workspaceId: teamId, accountId, ownerUserId })).status).toBe(200)
  expect((await worker.admin('PUT', '/admin/post-tokens', { source: 'slack', workspaceId: teamId, token: `xoxb-sample-token-${teamId}` })).status).toBe(204)
}

function slackMention(teamId: string, eventId: string, user: string, text: string, ts: string, channel = 'CROOM') {
  return {
    type: 'event_callback',
    team_id: teamId,
    event_id: eventId,
    authorizations: [{ user_id: 'UAPPBOT' }],
    event: { type: 'app_mention', user, text, channel, ts, channel_type: 'channel' }
  }
}

describe('access requests', () => {
  it('records a Slack mention from someone the bot does not take, for its owner only, and closes it once', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, 'TACCESS1', 'UOWNER')
    sources.slackUsers.USTRANGER = { name: 'riley', real_name: 'Riley Sample' }
    const rev = (await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TACCESS1', members: ['UMEMBER'] }])])).helloRev
    expect((await postSlack(worker.origin, SLACK_SECRET, slackMention('TACCESS1', 'EvA1', 'USTRANGER', '<@UAPPBOT> reviewer help me', '1700000100.000100'))).status).toBe(200)
    // Not heard: nothing reaches the host, and the thread is told.
    expect((await owner.api.poll(rev)).body!.deliveries).toEqual([])
    expect(sources.posted.at(-1)).toMatchObject({ source: 'slack', where: 'CROOM:1700000100.000100', text: expect.stringContaining("I've asked its owner") })
    // Asking again while it waits makes no second request.
    await postSlack(worker.origin, SLACK_SECRET, slackMention('TACCESS1', 'EvA2', 'USTRANGER', '<@UAPPBOT> reviewer please', '1700000101.000100'))

    const listed = ConnectorAccessRequestListSchema.parse((await owner.api.call('GET', '/v1/connector/access-requests')).json)
    expect(listed.requests).toHaveLength(1)
    expect(listed.requests[0]).toMatchObject({ botId: 'bot-1', source: 'slack', workspaceId: 'TACCESS1', requester: { id: 'USTRANGER', name: 'riley', handle: 'riley', detail: 'Riley Sample' } })
    const other = await keyedHost()
    expect(ConnectorAccessRequestListSchema.parse((await other.api.call('GET', '/v1/connector/access-requests')).json).requests).toEqual([])
    const requestId = listed.requests[0]!.requestId
    expect(await other.api.call('POST', `/v1/connector/access-requests/${requestId}/decision`, { v: 1, decision: 'granted' })).toEqual({ status: 404, json: { error: 'expired' } })

    expect((await owner.api.call('POST', `/v1/connector/access-requests/${requestId}/decision`, { v: 1, decision: 'granted' })).status).toBe(204)
    expect(await owner.api.call('POST', `/v1/connector/access-requests/${requestId}/decision`, { v: 1, decision: 'declined' })).toEqual({ status: 404, json: { error: 'expired' } })
    // Granted, and listed as such until the bot lists the person.
    const after = ConnectorAccessRequestListSchema.parse((await owner.api.call('GET', '/v1/connector/access-requests')).json)
    expect(after.requests).toEqual([])
    expect(after.granted?.map((entry) => entry.requestId)).toEqual([requestId])
    await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TACCESS1', members: ['UMEMBER', 'USTRANGER'] }])])
    expect(ConnectorAccessRequestListSchema.parse((await owner.api.call('GET', '/v1/connector/access-requests')).json).granted).toEqual([])
  })

  it('names a Linear person by the email Linear verified, and the owner link opens a request once', async () => {
    const owner = await keyedHost()
    expect((await worker.admin('POST', '/admin/installations', { source: 'linear', workspaceId: 'org-access-1', accountId: owner.accountId, ownerUserId: 'lin-owner', webhookSecret: LINEAR_SECRET, mentionNames: ['sample-bot'] })).status).toBe(200)
    await hello(owner.api, [bot([{ source: 'linear', workspaceId: 'org-access-1', members: [] }])])
    const comment = {
      action: 'create',
      type: 'Comment',
      organizationId: 'org-access-1',
      actor: { id: 'lin-stranger', name: 'Robin', email: 'robin@example.test', type: 'user' },
      data: { id: 'c-1', body: '@sample-bot look at this', issueId: 'issue-a1', issue: { id: 'issue-a1', identifier: 'SMP-1', team: { id: 't', key: 'SMP', name: 'S' } } }
    }
    expect((await postLinear(worker.origin, LINEAR_SECRET, comment, 'linear-access-1')).status).toBe(200)
    const [request] = ConnectorAccessRequestListSchema.parse((await owner.api.call('GET', '/v1/connector/access-requests')).json).requests
    expect(request).toMatchObject({ source: 'linear', requester: { id: 'lin-stranger', name: 'Robin', detail: 'robin@example.test' } })
    expect(await owner.api.call('POST', '/v1/connector/access-requests/redeem', { v: 1, token: 'A'.repeat(43) })).toEqual({ status: 410, json: { error: 'expired' } })
  })

  it('opens a request from the owner link once, only for the owner, and leaves it for the machine with the bot', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, 'TACCESS2', 'UOWNER')
    await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TACCESS2', members: [] }])])
    await postSlack(worker.origin, SLACK_SECRET, slackMention('TACCESS2', 'EvA3', 'UASKS', '<@UAPPBOT> hello', '1700000150.000100'))
    const token = /access-request\?t=([A-Za-z0-9_-]{43})/.exec(sources.posted.at(-1)!.text)![1]!
    const other = await keyedHost()
    expect(await other.api.call('POST', '/v1/connector/access-requests/redeem', { v: 1, token })).toEqual({ status: 403, json: { error: 'not_owner' } })
    expect(await owner.api.call('POST', '/v1/connector/access-requests/redeem', { v: 1, token, botIds: ['bot-elsewhere'] })).toEqual({ status: 404, json: { error: 'not_here' } })
    const opened = await owner.api.call('POST', '/v1/connector/access-requests/redeem', { v: 1, token, botIds: ['bot-1'] })
    expect(opened.status).toBe(200)
    expect(ConnectorAccessRequestSchema.parse(opened.json)).toMatchObject({ botId: 'bot-1', requester: { id: 'UASKS' } })
    expect(await owner.api.call('POST', '/v1/connector/access-requests/redeem', { v: 1, token })).toEqual({ status: 410, json: { error: 'expired' } })
  })
})

describe('member lookups', () => {
  it('finds a Linear workspace\'s active members by name, and a GitHub user by exact login', async () => {
    const owner = await keyedHost()
    expect((await worker.admin('POST', '/admin/installations', { source: 'linear', workspaceId: 'org-members-1', accountId: owner.accountId, ownerUserId: 'lin-o' })).status).toBe(200)
    expect((await worker.admin('PUT', '/admin/post-tokens', { source: 'linear', workspaceId: 'org-members-1', token: 'lin_app_members_token_01' })).status).toBe(204)
    sources.linearUsers = [
      { id: 'lu-1', name: 'Dana Sample', displayName: 'dana', active: true, guest: false },
      { id: 'lu-2', name: 'Dan Guest', displayName: 'dang', active: true, guest: true },
      { id: 'lu-3', name: 'Danny Gone', displayName: 'danny', active: false, guest: false }
    ]
    expect((await owner.api.call('GET', '/v1/connector/linear/workspaces/org-members-1/members?q=dan')).json).toEqual({ members: [{ id: 'lu-1', name: 'Dana Sample', handle: 'dana' }], complete: true })
    // Another account's workspace is not read.
    const other = await keyedHost()
    expect((await other.api.call('GET', '/v1/connector/linear/workspaces/org-members-1/members?q=dan')).status).toBe(404)

    sources.githubUsers['pat-reviewer'] = { id: 9900202, login: 'pat-reviewer', type: 'User' }
    sources.githubUsers['sample-org'] = { id: 1234, login: 'sample-org', type: 'Organization' }
    expect((await owner.api.call('GET', '/v1/connector/github/users?q=pat-reviewer')).json).toEqual({ members: [{ id: '9900202', name: 'pat-reviewer' }], complete: true })
    expect((await owner.api.call('GET', '/v1/connector/github/users?q=sample-org')).json).toEqual({ members: [], complete: true })
    expect((await owner.api.call('GET', '/v1/connector/github/users?q=nobody-here')).json).toEqual({ members: [], complete: true })
  })
})

describe('turn state', () => {
  it('keeps each conversation\'s turn, once per batch, and shows pickup and done in its Slack thread', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, 'TTURN1', 'UOWNER')
    const rev = (await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TTURN1', members: [] }])])).helloRev
    await postSlack(worker.origin, SLACK_SECRET, slackMention('TTURN1', 'EvT1', 'UOWNER', '<@UAPPBOT> summarize', '1700000200.000100'))
    const [start] = await pollUntil(owner.api, rev)
    const conversation = start!.conversation as { source: string; externalId: string }
    const at = Date.now()
    const started = { v: 1, helloRev: rev, seq: 1, events: [{ kind: 'linked', conversation, paneKey: 'pane-1', agent: 'claude' }, { kind: 'turn-started', conversation, paneKey: 'pane-1', at }] }
    expect((await owner.api.call('POST', '/v1/connector/events', started)).status).toBe(204)
    // A retry of the same batch changes nothing.
    expect((await owner.api.call('POST', '/v1/connector/events', started)).status).toBe(204)
    const turns = (await worker.admin('GET', `/admin/hosts/${encodeURIComponent(owner.hostId)}/turns`)).json as { conversation: string; working: boolean }[]
    expect(turns).toEqual([expect.objectContaining({ conversation: `slack:${conversation.externalId}`, working: true, agent: 'claude' })])
    expect(sources.reactions.filter((entry) => entry.where === 'CROOM:1700000200.000100')).toEqual([{ source: 'slack', where: 'CROOM:1700000200.000100', name: 'eyes' }])

    const ended = { v: 1, helloRev: rev, seq: 2, events: [{ kind: 'turn-ended', conversation, paneKey: 'pane-1', turnId: at, at: at + 5, stopReason: 'end_turn', origin: 'delivery' }] }
    expect((await owner.api.call('POST', '/v1/connector/events', ended)).status).toBe(204)
    expect(((await worker.admin('GET', `/admin/hosts/${encodeURIComponent(owner.hostId)}/turns`)).json as { working: boolean }[])[0]!.working).toBe(false)
    expect(sources.reactions.filter((entry) => entry.where === 'CROOM:1700000200.000100').map((entry) => `${entry.removed ? '-' : '+'}${entry.name}`)).toEqual(['+eyes', '-eyes', '+white_check_mark'])

    // Under an older hello the batch is refused; an unlinked chat frees its thread.
    expect(await owner.api.call('POST', '/v1/connector/events', { ...ended, helloRev: rev + 100, seq: 3 })).toEqual({ status: 409, json: { error: 'hello_required' } })
    expect((await owner.api.call('POST', '/v1/connector/events', { v: 1, helloRev: rev, seq: 3, events: [{ kind: 'unlinked', conversation, paneKey: 'pane-1' }] })).status).toBe(204)
    expect(await owner.api.call('POST', '/v1/connector/replies', { v: 1, replyId: 'after-unlink', conversation, turnId: Date.now(), text: 'late' })).toEqual({ status: 409, json: { error: 'not_this_hosts_thread' } })
  })
})

describe('turn answers (BAD-1934)', () => {
  // A cloud without replies.outbox gets a delivery's answer on its turn end, as a machine sends it.
  async function answeredThread(teamId: string, eventId: string, ts: string, channel = 'CROOM') {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, teamId, 'UOWNER')
    const answer = await hello(owner.api, [bot([{ source: 'slack', workspaceId: teamId, members: [] }])])
    expect(answer.features).not.toContain('replies.outbox')
    await postSlack(worker.origin, SLACK_SECRET, slackMention(teamId, eventId, 'UOWNER', '<@UAPPBOT> say one word', ts, channel))
    const [start] = await pollUntil(owner.api, answer.helloRev)
    const conversation = start!.conversation as { source: string; externalId: string }
    const at = Date.now()
    const started = { v: 1, helloRev: answer.helloRev, seq: 1, events: [{ kind: 'linked', conversation, paneKey: 'pane-1', agent: 'claude' }, { kind: 'turn-started', conversation, paneKey: 'pane-1', at }] }
    expect((await owner.api.call('POST', '/v1/connector/events', started)).status).toBe(204)
    const end = (seq: number, turnId: number, extra: Record<string, unknown>) => ({
      v: 1,
      helloRev: answer.helloRev,
      seq,
      events: [{ kind: 'turn-ended', conversation, paneKey: 'pane-1', turnId, at: turnId + 5, stopReason: 'end_turn', ...extra }]
    })
    return { owner, at, end }
  }

  it('posts the turn end\'s answer in its Slack thread once, before the done reaction', async () => {
    const { owner, at, end } = await answeredThread('TANSWER1', 'EvAn1', '1700000300.000100')
    const where = 'CROOM:1700000300.000100'
    const callsBefore = sources.calls.length
    expect((await owner.api.call('POST', '/v1/connector/events', end(2, at, { origin: 'delivery', lastAssistantMessage: 'marmalade' }))).status).toBe(204)
    expect(sources.posted.filter((post) => post.where === where)).toEqual([{ source: 'slack', where, text: 'marmalade', auth: 'Bearer xoxb-sample-token-TANSWER1' }])
    const order = sources.calls.slice(callsBefore).map((call) => call.path).filter((path) => path.startsWith('/slapi/api/'))
    expect(order).toEqual(['/slapi/api/chat.postMessage', '/slapi/api/reactions.remove', '/slapi/api/reactions.add'])
    expect(sources.reactions.filter((entry) => entry.where === where).map((entry) => `${entry.removed ? '-' : '+'}${entry.name}`)).toEqual(['+eyes', '-eyes', '+white_check_mark'])

    // The same turn's end again (a resend under a new seq) posts nothing new.
    expect((await owner.api.call('POST', '/v1/connector/events', end(3, at, { origin: 'delivery', lastAssistantMessage: 'marmalade' }))).status).toBe(204)
    // A stateOnly end's answer goes through the reply outbox, and a turn typed in Orca is not mirrored.
    expect((await owner.api.call('POST', '/v1/connector/events', end(4, at + 10, { origin: 'delivery', stateOnly: true, lastAssistantMessage: 'not from here' }))).status).toBe(204)
    expect((await owner.api.call('POST', '/v1/connector/events', end(5, at + 20, { origin: 'local', lastAssistantMessage: 'typed in Orca' }))).status).toBe(204)
    expect(sources.posted.filter((post) => post.where === where).map((post) => post.text)).toEqual(['marmalade'])
  })

  it('takes the events when Slack refuses the post, and the log names Slack\'s error', async () => {
    const { owner, at, end } = await answeredThread('TANSWER2', 'EvAn2', '1700000400.000100', 'CGONE1')
    expect((await owner.api.call('POST', '/v1/connector/events', end(2, at, { origin: 'delivery', lastAssistantMessage: 'lost word' }))).status).toBe(204)
    expect(sources.posted.filter((post) => post.where.startsWith('CGONE1'))).toEqual([])
    expect(sources.calls.filter((call) => call.path === '/slapi/api/chat.postMessage' && call.body.includes('CGONE1'))).toHaveLength(1)
    // The done reaction still shows the turn ended.
    expect(sources.reactions.filter((entry) => entry.where === 'CGONE1:1700000400.000100').map((entry) => entry.name).at(-1)).toBe('white_check_mark')
    for (let attempt = 0; attempt < 40 && !worker.log().includes('chat.postMessage answered channel_not_found'); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(worker.log()).toContain('turn answer not posted slack chat.postMessage answered channel_not_found')
  })
})

describe('actions and bot posts', () => {
  it('lists capabilities and places, posts once per postId, reads, reacts, edits and deletes in Slack', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, 'TACT1', 'UOWNER')
    const answer = await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TACT1', members: [] }])])
    expect(answer.features).toContain('actions')
    // BAD-1929: a machine sends its bots' Slack rows only to a cloud that lists this.
    expect(answer.features).toContain('slack.teams')
    const act = async (verb: string, ref?: string, args: Record<string, unknown> = {}) => {
      const response = await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb, ...(ref ? { ref } : {}), args })
      expect(response.status).toBe(200)
      return ConnectorActionResponseSchema.parse(response.json)
    }
    const capabilities = await act('capabilities')
    expect(capabilities.ok && capabilities.result.sources?.[0]).toMatchObject({ source: 'slack', verbs: { post: { status: 'yes', actor: 'bot' }, find: { status: 'no' } } })
    expect(await act('places')).toEqual({ ok: true, result: { workspaces: [{ source: 'slack', ref: 'slack:TACT1:workspace', label: 'TACT1' }] } })

    const posted = await act('post', 'slack:TACT1:CNEWS', { text: 'Deploy finished.', postId: 'post-1' })
    expect(posted).toMatchObject({ ok: true, result: { target: { ref: expect.stringMatching(/^slack:TACT1:CNEWS::1700000000\.\d+$/) } } })
    expect(await act('post', 'slack:TACT1:CNEWS', { text: 'Deploy finished.', postId: 'post-1' })).toEqual(posted)
    expect(sources.posted.filter((entry) => entry.text === 'Deploy finished.')).toHaveLength(1)
    const messageRef = (posted as { result: { target: { ref: string } } }).result.target.ref

    const read = await act('read', 'slack:TACT1:CNEWS')
    expect(read.ok && read.result.messages?.map((message) => message.text)).toContain('Deploy finished.')
    expect(await act('react', messageRef, { emoji: ':tada:' })).toMatchObject({ ok: true })
    expect(sources.reactions.at(-1)).toMatchObject({ source: 'slack', name: 'tada' })
    expect(await act('edit', messageRef, { text: 'Deploy finished (v2).' })).toMatchObject({ ok: true })
    expect(await act('delete', messageRef)).toMatchObject({ ok: true })
    expect(sources.edited.slice(-2).map((entry) => entry.text)).toEqual(['Deploy finished (v2).', null])

    // Refusals a bot can act on: another account's workspace, a bad ref, an unknown bot, a verb not served.
    expect(await act('post', 'slack:TOTHER:C1', { text: 'x' })).toMatchObject({ ok: false, refusal: 'not_reachable' })
    expect(await act('post', 'not a ref', { text: 'x' })).toMatchObject({ ok: false, refusal: 'bad_ref' })
    expect(await act('find', 'slack:TACT1:CNEWS')).toMatchObject({ ok: false, refusal: 'unsupported' })
    expect(ConnectorActionResponseSchema.parse((await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-x', verb: 'capabilities' })).json)).toMatchObject({ ok: false, refusal: 'unknown_bot' })
  })

  it('comments and reacts on GitHub as the app, and posts as the bot in a Slack channel and on a Linear issue', async () => {
    const owner = await keyedHost('acct_r_gh', String(FIXTURE.installer.id))
    expect((await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated())).status).toBe(200)
    await slackTeam(owner.accountId, 'TPOST1', 'UOWNER')
    expect((await worker.admin('POST', '/admin/installations', { source: 'linear', workspaceId: 'org-post-1', accountId: owner.accountId, ownerUserId: 'lin-o' })).status).toBe(200)
    expect((await worker.admin('PUT', '/admin/post-tokens', { source: 'linear', workspaceId: 'org-post-1', token: 'lin_app_post_token_0001' })).status).toBe(204)
    await hello(owner.api, [bot([{ source: 'github', workspaceId: String(FIXTURE.installationId), members: [] }, { source: 'slack', workspaceId: 'TPOST1', members: [] }, { source: 'linear', workspaceId: 'org-post-1', members: [] }])])

    // BAD-1938: find names a repository the account's installation reaches, by name, link or ref.
    const find = async (input: string, args: Record<string, unknown> = { of: 'place' }) =>
      ConnectorActionResponseSchema.parse((await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb: 'find', ref: input, args })).json)
    const repoRef = `github:${FIXTURE.installationId}:${FIXTURE.repo.id}`
    const found = { ok: true, result: { matches: [{ ref: repoRef, label: FIXTURE.repo.full_name, exact: true, key: FIXTURE.repo.full_name }] } }
    expect(await find(FIXTURE.repo.full_name)).toEqual(found)
    expect(await find(`https://github.com/${FIXTURE.repo.full_name.toUpperCase()}/actions/runs/123`)).toEqual(found)
    expect(await find(repoRef)).toEqual(found)
    expect(await find(repoRef, {})).toEqual(found)
    expect(await find('someone-else/private-repo')).toEqual({ ok: true, result: { matches: [] } })
    // BAD-1941: a ref saved under another app's installation (another cloud provider) is found by its repository id.
    expect(await find('github:9999999:7700301')).toEqual(found)
    for (const [input, args] of [[`${repoRef}:21`, { of: 'subject' }], ['#general', { of: 'place' }], ['SMP-5', { of: 'subject' }], [FIXTURE.repo.full_name, { of: 'project' }]] as const) {
      const refused = await find(input, args)
      expect(refused).toMatchObject({ ok: false, refusal: 'unsupported' })
      expect(refused.ok === false && refused.message).toContain('Blackfish Cloud finds only GitHub repositories so far')
    }

    const ref = `github:${FIXTURE.installationId}:${FIXTURE.repo.id}:21`
    const posted = ConnectorActionResponseSchema.parse((await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb: 'post', ref, args: { text: 'Looks good to me.', postId: 'gh-1' } })).json)
    expect(posted).toMatchObject({ ok: true, result: { target: { ref: expect.stringMatching(new RegExp(`^${ref}:\\d+$`)), label: `${FIXTURE.repo.full_name}#21` } } })
    expect(sources.posted.at(-1)).toMatchObject({ source: 'github', where: `${FIXTURE.repo.full_name}#21`, text: 'Looks good to me.' })
    const commentRef = (posted as { result: { target: { ref: string } } }).result.target.ref
    expect(ConnectorActionResponseSchema.parse((await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb: 'react', ref: commentRef, args: { emoji: 'rocket' } })).json)).toMatchObject({ ok: true })
    expect(sources.reactions.at(-1)).toMatchObject({ source: 'github', name: 'rocket' })

    expect(await owner.api.call('POST', '/v1/connector/bots/bot-1/posts', { v: 1, postId: 'p-1', channelId: 'CANNOUNCE', text: 'Nightly build is green.' })).toEqual({ status: 200, json: {} })
    expect(await owner.api.call('POST', '/v1/connector/bots/bot-1/posts', { v: 1, postId: 'p-1', channelId: 'CANNOUNCE', text: 'Nightly build is green.' })).toEqual({ status: 200, json: {} })
    expect(sources.posted.filter((entry) => entry.text === 'Nightly build is green.')).toEqual([expect.objectContaining({ source: 'slack', where: 'CANNOUNCE:', auth: 'Bearer xoxb-sample-token-TPOST1' })])
    expect(await owner.api.call('POST', '/v1/connector/bots/bot-1/linear/comments', { v: 1, postId: 'l-1', issue: 'SMP-12', text: 'Release notes are up.' })).toEqual({ status: 200, json: {} })
    expect(sources.posted.at(-1)).toEqual({ source: 'linear', where: 'SMP-12', text: 'Release notes are up.', auth: 'Bearer lin_app_post_token_0001' })
    // Only a bot this host lists posts.
    expect((await owner.api.call('POST', '/v1/connector/bots/bot-x/posts', { v: 1, postId: 'p-2', channelId: 'C1', text: 'x' })).status).toBe(404)
  })
})

describe('edit and delete only the bot\'s own comments (BAD-1916)', () => {
  it('refuses a GitHub or Linear comment someone else wrote, and still edits and deletes the bot\'s own', async () => {
    const owner = await keyedHost()
    const installation = '4242916'
    expect((await worker.admin('POST', '/admin/installations', { source: 'github', workspaceId: installation, accountId: owner.accountId, ownerUserId: 'gh-o' })).status).toBe(200)
    expect((await worker.admin('POST', '/admin/installations', { source: 'linear', workspaceId: 'org-own-1', accountId: owner.accountId, ownerUserId: 'lin-o' })).status).toBe(200)
    expect((await worker.admin('PUT', '/admin/post-tokens', { source: 'linear', workspaceId: 'org-own-1', token: 'lin_app_post_token_0916' })).status).toBe(204)
    await hello(owner.api, [bot([{ source: 'github', workspaceId: installation, members: [] }, { source: 'linear', workspaceId: 'org-own-1', members: [] }])])
    const act = async (verb: string, ref: string, args: Record<string, unknown> = {}) =>
      ConnectorActionResponseSchema.parse((await owner.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb, ref, args })).json)
    const editedBefore = sources.edited.length

    // GitHub: a reviewer's comment on the same pull request, and the bot's own.
    const thread = `github:${installation}:${FIXTURE.repo.id}:31`
    sources.othersGithubComments['8800001'] = { where: `${FIXTURE.repo.full_name}#31`, login: 'pat-reviewer' }
    const refusedGh = { ok: false, refusal: 'not_own', message: expect.stringContaining('did not write') }
    expect(await act('edit', `${thread}:8800001`, { text: 'rewritten' })).toMatchObject(refusedGh)
    expect(await act('delete', `${thread}:8800001`)).toMatchObject(refusedGh)
    const ghPosted = await act('post', thread, { text: 'Bot note.' })
    const ghRef = (ghPosted as { result: { target: { ref: string } } }).result.target.ref
    // The bot's own comment named under another pull request is not taken either.
    expect(await act('edit', ghRef.replace(':31:', ':32:'), { text: 'moved' })).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(await act('edit', ghRef, { text: 'Bot note (v2).' })).toMatchObject({ ok: true })
    expect(await act('delete', ghRef)).toMatchObject({ ok: true })

    // Linear: a person's comment on the issue, and the bot's own.
    sources.othersLinearComments['comment-of-person'] = { issue: 'SMP-31', userId: 'linear-person-2' }
    const refusedLin = { ok: false, refusal: 'not_own', message: expect.stringContaining('did not write') }
    expect(await act('edit', 'linear:org-own-1:SMP-31::comment-of-person', { text: 'rewritten' })).toMatchObject(refusedLin)
    expect(await act('delete', 'linear:org-own-1:SMP-31::comment-of-person')).toMatchObject(refusedLin)
    const linPosted = await act('post', 'linear:org-own-1:SMP-31', { text: 'Bot update.' })
    const linRef = (linPosted as { result: { target: { ref: string } } }).result.target.ref
    expect(await act('edit', linRef.replace(':SMP-31:', ':SMP-99:'), { text: 'moved' })).toMatchObject({ ok: false, refusal: 'not_found' })
    expect(await act('edit', linRef, { text: 'Bot update (v2).' })).toMatchObject({ ok: true })
    expect(await act('delete', linRef)).toMatchObject({ ok: true })

    // Only the bot's own two comments were changed at the source.
    expect(sources.edited.slice(editedBefore)).toEqual([
      { source: 'github', where: ghRef.split(':').at(-1), text: 'Bot note (v2).' },
      { source: 'github', where: ghRef.split(':').at(-1), text: null },
      { source: 'linear', where: linRef.split(':').at(-1), text: 'Bot update (v2).' },
      { source: 'linear', where: linRef.split(':').at(-1), text: null }
    ])
  })
})

describe('where a bot may act', () => {
  it('acts anywhere in its account\'s own workspace, and elsewhere only in a thread bound to its host', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, sources.slack.teamId, 'UOWNER')
    // Another account whose person proved on a Slack trip that they belong to the same team.
    const member = await keyedHost()
    const started = (await member.api.call('POST', '/v1/connector/slack/connect', { v: 1, loopbackPort: 47_002, loopbackNonce: 'm'.repeat(43) })).json as { authorizeUrl: string }
    const landed = await browse(started.authorizeUrl, (url) => url.host === '127.0.0.1:47002')
    expect((await member.api.call('POST', '/v1/connector/slack/connect/redeem', { v: 1, result: landed.url.searchParams.get('r') })).status).toBe(200)
    const rev = (await hello(member.api, [bot([{ source: 'slack', workspaceId: sources.slack.teamId, members: [] }])])).helloRev
    const act = async (verb: string, ref: string, args: Record<string, unknown> = {}) =>
      ConnectorActionResponseSchema.parse((await member.api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb, ref, args })).json)
    expect(await act('read', `slack:${sources.slack.teamId}:CPRIVATE`)).toMatchObject({ ok: false, refusal: 'not_reachable' })
    expect(await member.api.call('POST', '/v1/connector/bots/bot-1/posts', { v: 1, postId: 'm-1', channelId: 'CPRIVATE', text: 'x' })).toEqual({ status: 409, json: { error: 'not_installed' } })
    // The member's own mention binds the thread to their host: there the bot acts.
    await postSlack(worker.origin, SLACK_SECRET, slackMention(sources.slack.teamId, 'EvM1', sources.slack.userId, '<@UAPPBOT> hi', '1700000500.000100'))
    expect(await pollUntil(member.api, rev)).toHaveLength(1)
    expect(await act('post', `slack:${sources.slack.teamId}:CROOM:1700000500.000100`, { text: 'In the thread.' })).toMatchObject({ ok: true })
  })
})

function signedInteraction(payload: unknown) {
  const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac('sha256', SLACK_SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}`
  return fetch(`${worker.origin}/webhooks/slack/interactions`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature },
    body
  })
}

describe('item asks', () => {
  it('posts a question card in the item\'s thread, revises and retires it, and a member\'s press answers once', async () => {
    const owner = await keyedHost()
    await slackTeam(owner.accountId, 'TITEM1', 'UOWNER')
    const answer = await hello(owner.api, [bot([{ source: 'slack', workspaceId: 'TITEM1', members: ['UMEMBER'] }])], ['trigger', 'reply', 'item.ask.card'])
    expect(answer.features).toContain('item.ask.card')
    await postSlack(worker.origin, SLACK_SECRET, slackMention('TITEM1', 'EvI1', 'UOWNER', '<@UAPPBOT> plan the release', '1700000300.000100'))
    const [start] = await pollUntil(owner.api, answer.helloRev)
    const conversation = start!.conversation as { source: 'slack'; externalId: string }
    const base = { v: 1, botId: 'bot-1', itemUid: 'item-uid-1', cycle: 1, conversation }
    const open = { ...base, revision: 1, state: 'open', askEventId: 1, itemNumber: 7, title: 'Pick a release day', content: { mode: 'structured', questions: [{ prompt: 'Which day?', options: [{ label: 'Tuesday' }, { label: 'Thursday' }], recommended: 1 }] } }
    const sync = async (body: unknown) => ConnectorItemAskSyncResponseSchema.parse((await owner.api.call('POST', '/v1/connector/item-asks', body)).json)
    const posted = await sync(open)
    expect(posted).toMatchObject({ status: 'posted', cycle: 1, revision: 1, receiptId: expect.any(String) })
    expect(await sync(open)).toEqual(posted)
    const card = sources.posted.at(-1)!
    expect(card).toMatchObject({ source: 'slack', where: 'CROOM:1700000300.000100', text: expect.stringContaining('Item #7: Pick a release day') })
    expect(JSON.stringify(card.blocks)).toContain('item_ask:1')
    // A new revision is the same card, revised; an older one is stale; another cycle waits for this one to be retired.
    expect(await sync({ ...open, revision: 2, title: 'Pick a release day (revised)' })).toEqual({ status: 'posted', cycle: 1, revision: 2, receiptId: posted.receiptId })
    expect(sources.edited.at(-1)).toMatchObject({ source: 'slack', where: `CROOM:${posted.receiptId}`, text: expect.stringContaining('(revised)') })
    expect((await sync(open)).status).toBe('stale')
    expect((await sync({ ...open, cycle: 2, askEventId: 2, revision: 1 })).status).toBe('active_cycle_conflict')

    // Someone not on Who can ask presses: nothing happens. A member presses Thursday: one answer.
    const press = (user: string) => ({ type: 'block_actions', team: { id: 'TITEM1' }, user: { id: user, name: user.toLowerCase() }, channel: { id: 'CROOM' }, message: { ts: posted.receiptId }, actions: [{ action_id: 'item_ask:1', action_ts: `${Date.now()}.1` }] })
    expect((await signedInteraction(press('USTRANGER'))).status).toBe(200)
    expect((await owner.api.poll(answer.helloRev)).body!.deliveries).toEqual([])
    expect((await signedInteraction(press('UMEMBER'))).status).toBe(200)
    expect((await signedInteraction(press('UMEMBER'))).status).toBe(200)
    const answers = await pollUntil(owner.api, answer.helloRev)
    expect(answers).toHaveLength(1)
    expect(ConnectorDeliverySchema.safeParse(answers[0]).success).toBe(true)
    expect(answers[0]).toMatchObject({ kind: 'item_answer', itemUid: 'item-uid-1', cycle: 1, revision: 2, originConversation: conversation, actor: { userId: 'UMEMBER', role: 'member' }, answer: { mode: 'structured', answers: [{ optionIndices: [1] }] } })

    expect((await sync({ ...base, revision: 3, state: 'terminal', reason: 'answered' })).status).toBe('retired')
    expect(sources.edited.at(-1)).toMatchObject({ source: 'slack', where: `CROOM:${posted.receiptId}` })
    // Only the host the thread is bound to syncs it.
    const other = await keyedHost()
    await hello(other.api, [bot([])])
    expect((await other.api.call('POST', '/v1/connector/item-asks', open)).status).toBe(409)
  })
})

describe('webhooks', () => {
  const rule = (hookId: string, extra: Record<string, unknown> = {}) => ({ id: `wh-${hookId}`, automationId: 'auto-hook', botId: 'bot-1', source: 'webhook', event: 'call', rev: 1, graceMinutes: 60, ...extra })

  it('mints a hook, takes a keyed call that matches its rule, and grants its run once', async () => {
    const owner = await keyedHost()
    const first = await hello(owner.api, [bot([])], ['trigger', 'webhook'])
    expect(first.features).toContain('webhooks')
    const minted = await owner.api.call('POST', '/v1/connector/webhooks', { v: 1, operationId: 'op-mint-1', automationId: 'auto-hook', botId: 'bot-1' })
    expect(minted.status).toBe(200)
    const hook = WebhookViewSchema.parse(minted.json)
    expect(hook).toMatchObject({ state: 'pending', keyGeneration: 1, url: `${worker.origin}/hooks/${hook.hookId}`, pendingCalls: 0 })
    expect((await owner.api.call('POST', '/v1/connector/webhooks', { v: 1, operationId: 'op-mint-1', automationId: 'auto-hook', botId: 'bot-1' })).json).toEqual(minted.json)
    const rev = (await hello(owner.api, [bot([])], ['trigger', 'webhook'], [rule(hook.hookId, { where: [{ path: 'body.action', op: '=', values: ['deploy'] }], subjectFrom: 'body.service' })])).helloRev
    expect(WebhookViewSchema.parse((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}`)).json).state).toBe('live')

    const { key } = (await owner.api.call('POST', `/v1/connector/webhooks/${hook.hookId}/reveal`, { v: 1 })).json as { key: string }
    expect(key).toMatch(/^orcawh_/)
    const call = (body: unknown, path = `/hooks/${hook.hookId}/${key}`, headers: Record<string, string> = {}) =>
      fetch(`${worker.origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    expect((await call({ action: 'deploy' }, `/hooks/${hook.hookId}/orcawh_${'x'.repeat(43)}`)).status).toBe(401)
    const ignored = (await (await call({ action: 'other' })).json()) as { status: string }
    expect(ignored.status).toBe('ignored')
    const taken = (await (await call({ action: 'deploy', service: 'api', note: `key ${key}` }, `/hooks/${hook.hookId}`, { authorization: `Bearer ${key}`, 'x-trace': 'kept' })).json()) as { callId: string; status: string }
    expect(taken.status).toBe('queued')

    const [delivery] = await pollUntil(owner.api, rev)
    expect(ConnectorDeliverySchema.safeParse(delivery).success).toBe(true)
    expect(delivery).toMatchObject({ kind: 'trigger', triggerId: `wh-${hook.hookId}`, conversation: { source: 'webhook' }, event: { key: taken.callId, actorId: `webhook:${hook.hookId}`, subject: 'api', webhook: { callId: taken.callId, hostGen: 1 } } })
    const envelope = WebhookEnvelopeSchema.parse((await owner.api.call('GET', `/v1/connector/webhook-calls/${taken.callId}/envelope`)).json)
    expect(envelope.headers['x-trace']).toBe('kept')
    expect(envelope.headers.authorization).toBeUndefined()
    expect(JSON.stringify(envelope)).not.toContain(key)
    const callState = async (callId: string) =>
      WebhookCallsSchema.parse((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}/calls`)).json).calls.find((row) => row.kind === 'call' && row.callId === callId)
    expect(await callState(taken.callId)).toMatchObject({ state: 'queued' })
    // The host taking the delivery is what the call's history shows as delivered.
    expect((await owner.api.ack(rev, [{ deliveryId: delivery!.deliveryId, step: 'received' }])).status).toBe(204)
    expect(await callState(taken.callId)).toMatchObject({ state: 'delivered' })
    expect(await owner.api.call('POST', `/v1/connector/webhook-calls/${taken.callId}/start`, { v: 1, runId: 'run-1' })).toEqual({ status: 200, json: { started: true, runId: 'run-1' } })
    // Done after the run started leaves it started.
    expect((await owner.api.ack(rev, [{ deliveryId: delivery!.deliveryId, step: 'done', result: { outcome: 'accepted' } }])).status).toBe(204)
    expect(await callState(taken.callId)).toMatchObject({ state: 'started' })
    expect(await owner.api.call('POST', `/v1/connector/webhook-calls/${taken.callId}/start`, { v: 1, runId: 'run-1' })).toEqual({ status: 200, json: { started: true, runId: 'run-1' } })
    expect(await owner.api.call('POST', `/v1/connector/webhook-calls/${taken.callId}/start`, { v: 1, runId: 'run-2' })).toEqual({ status: 409, json: { error: 'started_for_another_run', runId: 'run-1' } })
    const calls = WebhookCallsSchema.parse((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}/calls`)).json).calls
    expect(calls.filter((row) => row.kind === 'call').map((row) => row.kind === 'call' && row.state)).toEqual(['started', 'ignored'])
    expect(calls.some((row) => row.kind === 'refused')).toBe(true)
    // Another host sees no such hook or call.
    const other = await keyedHost()
    expect((await other.api.call('GET', `/v1/connector/webhooks/${hook.hookId}`)).status).toBe(404)
    expect((await other.api.call('GET', `/v1/connector/webhook-calls/${taken.callId}/envelope`)).status).toBe(404)
  })

  it('checks a sender\'s signature, pauses, rotates with and without stopping, samples and deletes', async () => {
    const owner = await keyedHost()
    await hello(owner.api, [bot([])], ['trigger', 'webhook'])
    const hook = WebhookViewSchema.parse((await owner.api.call('POST', '/v1/connector/webhooks', { v: 1, operationId: 'op-mint-2', automationId: 'auto-hook', botId: 'bot-1' })).json)
    const rev = (await hello(owner.api, [bot([])], ['trigger', 'webhook'], [rule(hook.hookId)])).helloRev
    const { key } = (await owner.api.call('POST', `/v1/connector/webhooks/${hook.hookId}/reveal`, { v: 1 })).json as { key: string }
    const generated = (await owner.api.call('PUT', `/v1/connector/webhooks/${hook.hookId}/secret`, { v: 1, operationId: 'op-secret-1', adapter: 'github', generate: true })).json as { secret: string }
    expect(generated.secret).toMatch(/^[0-9a-f]{64}$/)
    const body = JSON.stringify({ zen: 'Keep it simple.' })
    const signed = (secret: string) => ({ 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`, 'x-github-delivery': crypto.randomUUID() })
    expect((await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: signed('wrong-secret'), body })).status).toBe(401)
    const delivered = signed(generated.secret)
    expect(((await (await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: delivered, body })).json()) as { status: string }).status).toBe('queued')
    expect(((await (await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: delivered, body })).json()) as { status: string }).status).toBe('duplicate')
    const [first] = await pollUntil(owner.api, rev)
    const firstCall = (first!.event as { key: string }).key
    expect((await owner.api.call('POST', `/v1/connector/webhook-calls/${firstCall}/start`, { v: 1, runId: 'run-a' })).json).toEqual({ started: true, runId: 'run-a' })

    expect(WebhookViewSchema.parse((await owner.api.call('PUT', `/v1/connector/webhooks/${hook.hookId}/state`, { v: 1, operationId: 'op-pause-1', state: 'paused' })).json)).toMatchObject({ state: 'paused', epoch: 1 })
    expect(((await (await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: signed(generated.secret), body })).json()) as { status: string }).status).toBe('paused')
    expect(WebhookViewSchema.parse((await owner.api.call('PUT', `/v1/connector/webhooks/${hook.hookId}/state`, { v: 1, operationId: 'op-live-1', state: 'live' })).json).state).toBe('live')

    // A rotation keeps the old key working a while; stopping now ends it and cancels waiting calls.
    expect((await owner.api.call('POST', `/v1/connector/webhooks/${hook.hookId}/rotate`, { v: 1, operationId: 'op-rot-1', stopNow: false })).json).toEqual({ cancelledCalls: 0 })
    const rotated = WebhookViewSchema.parse((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}`)).json)
    expect(rotated.keyGeneration).toBe(2)
    expect(rotated.previousKeyExpiresAt).toBeGreaterThan(Date.now())
    expect((await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: signed(generated.secret), body })).status).toBe(200)
    expect((await owner.api.call('POST', `/v1/connector/webhooks/${hook.hookId}/rotate`, { v: 1, operationId: 'op-rot-2', stopNow: true })).json).toEqual({ cancelledCalls: 1 })
    expect((await fetch(`${worker.origin}/hooks/${hook.hookId}/${key}`, { method: 'POST', headers: signed(generated.secret), body })).status).toBe(401)
    expect((await owner.api.poll(rev)).body!.deliveries).toEqual([])

    const sample = (await owner.api.call('POST', `/v1/connector/webhooks/${hook.hookId}/sample`, { v: 1, operationId: 'op-sample-1' })).json as { callId: string }
    const [sampled] = await pollUntil(owner.api, rev)
    expect(sampled).toMatchObject({ event: { key: sample.callId, webhook: { sample: true } } })
    // A host that refuses the delivery: the call's history says refused, and it never starts.
    expect((await owner.api.ack(rev, [{ deliveryId: sampled!.deliveryId, step: 'done', result: { outcome: 'refused', reason: 'automation_off' } }])).status).toBe(204)
    const sampledRow = WebhookCallsSchema.parse((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}/calls`)).json).calls.find((row) => row.kind === 'call' && row.callId === sample.callId)
    expect(sampledRow).toMatchObject({ state: 'refused' })
    expect((await owner.api.call('POST', `/v1/connector/webhook-calls/${sample.callId}/start`, { v: 1, runId: 'run-s' })).status).toBe(410)

    expect((await owner.api.call('DELETE', `/v1/connector/webhooks/${hook.hookId}`)).status).toBe(204)
    expect((await owner.api.call('GET', `/v1/connector/webhook-calls/${sample.callId}/envelope`)).status).toBe(404)
    expect((await owner.api.call('GET', `/v1/connector/webhooks/${hook.hookId}`)).status).toBe(404)
    // The next hello that still lists its rule hears it is gone.
    expect((await hello(owner.api, [bot([])], ['trigger', 'webhook'], [rule(hook.hookId)])).webhookTombstones).toEqual([hook.hookId])
  })
})
