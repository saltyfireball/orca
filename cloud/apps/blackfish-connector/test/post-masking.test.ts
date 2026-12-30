// BAD-2196, BAD-2243: the Worker takes keys out of what it posts, for a computer whose Orca does not yet.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hostApi, helloBody } from './connector-client'
import { startFakeSources, type FakeSources } from './fake-sources'
import {
  FIXTURE,
  githubInstallationCreated,
  githubIssueComment,
  postGitHub,
  postLinear,
  postSlack,
  startConnectorWorker,
  type LocalWorker
} from './worker-harness'

const GITHUB_SECRET = 'github-webhook-secret-for-masking-tests'
const LINEAR_SECRET = 'linear-webhook-secret-for-masking-tests'
const SLACK_SECRET = 'slack-signing-secret-for-masking-tests'
// Made up, and put together at runtime so no secret scanner takes it for a real one.
const KEY = ['ghp', 'FAKE1'.repeat(8).slice(0, 36)].join('_')

let worker: LocalWorker
let sources: FakeSources

beforeAll(async () => {
  sources = await startFakeSources()
  worker = await startConnectorWorker({
    ...sources.vars,
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app',
    SLACK_SIGNING_SECRET: SLACK_SECRET
  })
  sources.setWorkerOrigin(worker.origin)
})

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

async function hostOn(source: 'github' | 'linear' | 'slack', workspaceId: string, owner: string) {
  const accountId = `acct_mask_${source}`
  await worker.admin('POST', '/admin/accounts', {
    id: accountId,
    ...(source === 'github' ? { githubUserId: owner } : {})
  })
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  const api = hostApi(worker.origin, (made.json as { key: string }).key)
  if (source !== 'github') {
    await worker.admin('POST', '/admin/installations', {
      source,
      workspaceId,
      accountId,
      ownerUserId: owner,
      ...(source === 'linear' ? { webhookSecret: LINEAR_SECRET, mentionNames: ['sample-bot'] } : {})
    })
    await worker.admin('PUT', '/admin/post-tokens', {
      source,
      workspaceId,
      token: source === 'slack' ? 'xoxb-sample-bot-token-0001' : 'lin_app_sample_token_0001'
    })
  }
  const answer = await api.call('PUT', '/v1/connector/hello', {
    ...helloBody([], ['trigger', 'reply']),
    bots: [
      {
        id: 'bot-1',
        name: 'Reviewer',
        agent: 'claude',
        members: [],
        paused: false,
        handle: 'reviewer',
        sharedAppWorkspaces: [
          {
            source,
            workspaceId,
            members: source === 'github' ? [String(FIXTURE.commenter.id)] : []
          }
        ]
      }
    ]
  })
  return { api, rev: (answer.json as { helloRev: number }).helloRev }
}

/** Answers the conversation the mention started, and reads what reached the source. */
async function answered({ api, rev }: Awaited<ReturnType<typeof hostOn>>) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const start = (await api.poll(rev)).body?.deliveries[0] as { conversation: unknown } | undefined
    if (start) {
      const replied = await api.call('POST', '/v1/connector/replies', {
        v: 1,
        replyId: 'reply-key',
        conversation: start.conversation,
        turnId: 1,
        text: `The log says ${KEY}.`
      })
      expect(replied.status).toBe(200)
      return sources.posted.at(-1)
    }
  }
  throw new Error('no delivery')
}

/** BAD-2243: a bot's own post, then an edit of it, as an older host sends them. */
async function postedAndEdited({ api }: Awaited<ReturnType<typeof hostOn>>, ref: string) {
  const act = (verb: string, at: string, args: Record<string, unknown>) =>
    api.call('POST', '/v1/connector/actions', { v: 1, botId: 'bot-1', verb, ref: at, args })
  const text = `The log says ${KEY}.`
  const before = sources.posted.length
  const first = await act('post', ref, { text, postId: `own-${ref}` })
  expect(first.json).toMatchObject({ ok: true })
  // The same post again, after a lost answer, is the first one.
  expect((await act('post', ref, { text, postId: `own-${ref}` })).json).toEqual(first.json)
  expect(sources.posted).toHaveLength(before + 1)
  const made = (first.json as { result: { target: { ref: string } } }).result.target.ref
  expect((await act('edit', made, { text })).json).toMatchObject({ ok: true })
  return [sources.posted.at(-1)?.text, sources.edited.at(-1)?.text]
}

const MASKED = 'The log says [GitHub token removed].'

describe('postReply, and a post and edit of its own', () => {
  it('takes a key out of a GitHub comment', async () => {
    sources.github.installations.push({
      id: FIXTURE.installationId,
      login: FIXTURE.installer.login
    })
    await worker.admin('POST', '/admin/accounts', {
      id: 'acct_mask_github',
      githubUserId: String(FIXTURE.installer.id)
    })
    await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated())
    const host = await hostOn(
      'github',
      String(FIXTURE.installationId),
      String(FIXTURE.installer.id)
    )
    await postGitHub(
      worker.origin,
      GITHUB_SECRET,
      'issue_comment',
      githubIssueComment('@sample-app reviewer look')
    )
    expect(await answered(host)).toMatchObject({
      source: 'github',
      text: 'The log says [GitHub token removed].'
    })
    expect(await postedAndEdited(host, `github:${FIXTURE.installationId}:7700301:12`)).toEqual([
      MASKED,
      MASKED
    ])
  })

  it('takes a key out of a Slack message', async () => {
    const host = await hostOn('slack', 'TMASK1', 'UOWNER')
    await postSlack(worker.origin, SLACK_SECRET, {
      type: 'event_callback',
      team_id: 'TMASK1',
      event_id: 'EvMask1',
      authorizations: [{ user_id: 'UAPPBOT' }],
      event: {
        type: 'app_mention',
        user: 'UOWNER',
        text: '<@UAPPBOT> look',
        channel: 'CROOM',
        ts: '1700000001.000100',
        channel_type: 'channel'
      }
    })
    expect(await answered(host)).toMatchObject({
      source: 'slack',
      text: 'The log says [GitHub token removed].'
    })
    expect(await postedAndEdited(host, 'slack:TMASK1:CROOM')).toEqual([MASKED, MASKED])
  })

  it('takes a key out of a Linear comment', async () => {
    const host = await hostOn('linear', 'org-mask-1', 'linear-owner')
    const issue = {
      id: 'issue-9',
      identifier: 'SMP-9',
      team: { id: 'team-1', key: 'SMP', name: 'Sample' }
    }
    await postLinear(
      worker.origin,
      LINEAR_SECRET,
      {
        action: 'create',
        type: 'Comment',
        organizationId: 'org-mask-1',
        url: 'https://linear.app/sample/issue/SMP-9/sample#comment-1',
        actor: { id: 'linear-owner', name: 'Olive', type: 'user' },
        data: { id: 'comment-1', body: '@sample-bot look', issueId: 'issue-9', issue }
      },
      'linear-mask-1'
    )
    expect(await answered(host)).toMatchObject({
      source: 'linear',
      text: 'The log says [GitHub token removed].'
    })
    expect(await postedAndEdited(host, 'linear:org-mask-1:SMP-9')).toEqual([MASKED, MASKED])
  })
})
