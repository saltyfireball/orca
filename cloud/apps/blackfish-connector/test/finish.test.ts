// BAD-1893: the rest of the connector contract, in workerd end to end over HTTP against a local
// stand-in for GitHub, Linear and Slack: connect trips (with the connect-login seal), links and
// default bots, bot conversations a person starts and continues with replies posted back to the
// source, and bot shares. Made-up people, workspaces and secrets only.
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createConnectLoginKey,
  openConnectLogin
} from '../../../packages/connector-contract/src/connect-login-seal'
import { ConnectorConnectRedeemSchema } from '../../../packages/connector-contract/src/connect-messages'
import { ConnectorSharesMineSchema } from '../../../packages/connector-contract/src/share-messages'
import { ConnectorDeliverySchema } from '../../../packages/connector-contract/src/delivery-messages'
import { browse, startFakeSources, type FakeSources } from './fake-sources'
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
const LINEAR_APP_SECRET = 'linear-app-webhook-secret-for-tests-only'
const SLACK_SECRET = 'slack-signing-secret-for-tests-only'
const NONCE = 'n'.repeat(43)

let worker: LocalWorker
let sources: FakeSources
let signingKey: CryptoKey

beforeAll(async () => {
  sources = await startFakeSources()
  const pair = await generateKeyPair('ES256')
  signingKey = pair.privateKey as CryptoKey
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256', use: 'sig' }
  worker = await startConnectorWorker({
    ...sources.vars,
    GITHUB_WEBHOOK_SECRET: GITHUB_SECRET,
    GITHUB_APP_SLUG: 'sample-app',
    SLACK_SIGNING_SECRET: SLACK_SECRET,
    LINEAR_APP_WEBHOOK_SECRET: LINEAR_APP_SECRET,
    LOGIN_JWKS: JSON.stringify({ keys: [jwk] })
  })
  sources.setWorkerOrigin(worker.origin)
})

afterAll(async () => {
  await worker?.stop()
  await sources?.stop()
})

let counter = 0
async function keyedHost(accountId = `acct_${++counter}`, githubUserId?: string) {
  expect(
    (
      await worker.admin('POST', '/admin/accounts', {
        id: accountId,
        ...(githubUserId ? { githubUserId } : {})
      })
    ).status
  ).toBe(200)
  const made = await worker.admin('POST', '/admin/hosts', { accountId, name: 'desk' })
  const { key, hostId } = made.json as { key: string; hostId: string }
  return { accountId, hostId, api: hostApi(worker.origin, key) }
}

/** A whole trip as the desktop and the browser make it; the redeem's status and body. */
async function trip(
  api: ReturnType<typeof hostApi>,
  source: string,
  extra: Record<string, unknown> = {}
) {
  const started = await api.call('POST', `/v1/connector/${source}/connect`, {
    v: 1,
    loopbackPort: 47_001,
    loopbackNonce: NONCE,
    ...extra
  })
  expect(started.status).toBe(200)
  const { authorizeUrl } = started.json as { authorizeUrl: string }
  const landed = await browse(authorizeUrl, (url) => url.host === '127.0.0.1:47001')
  expect(landed.url.pathname).toBe('/connector/done')
  expect(landed.url.searchParams.get('n')).toBe(NONCE)
  const result = landed.url.searchParams.get('r')!
  return {
    result,
    redeem: () => api.call('POST', `/v1/connector/${source}/connect/redeem`, { v: 1, result })
  }
}

function bot(rows: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id: 'bot-1',
    name: 'Reviewer',
    agent: 'claude',
    members: [],
    paused: false,
    handle: 'reviewer',
    sharedAppWorkspaces: rows,
    ...extra
  }
}

async function hello(
  api: ReturnType<typeof hostApi>,
  bots: unknown[],
  extra: Record<string, unknown> = {}
): Promise<number> {
  const answer = await api.call('PUT', '/v1/connector/hello', {
    ...helloBody([], ['trigger', 'reply']),
    bots,
    ...extra
  })
  expect(answer.status).toBe(200)
  return (answer.json as { helloRev: number }).helloRev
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

describe('connect trips', () => {
  it('links a GitHub user through the loopback, once, and only for the account that started it', async () => {
    const { api, accountId } = await keyedHost()
    const first = await trip(api, 'github')
    const other = await keyedHost()
    expect(
      await other.api.call('POST', '/v1/connector/github/connect/redeem', {
        v: 1,
        result: first.result
      })
    ).toEqual({ status: 409, json: { error: 'wrong_account' } })
    const redeemed = await first.redeem()
    expect(redeemed.status).toBe(200)
    expect(ConnectorConnectRedeemSchema.parse(redeemed.json)).toEqual({
      identity: { userId: '9900101', name: 'Octo Owner', handle: 'octo-owner' },
      install: 'none'
    })
    expect(await first.redeem()).toEqual({ status: 409, json: { error: 'expired' } })
    const links = await api.call('GET', '/v1/connector/links')
    expect((links.json as { links: unknown[] }).links).toEqual([
      expect.objectContaining({
        source: 'github',
        workspaceId: 'github.com',
        userId: '9900101',
        name: 'octo-owner'
      })
    ])
    expect(accountId).toMatch(/^acct_/)
  })

  it("adds access on GitHub: the install page, then the setup return, and the installation is the account's", async () => {
    const { api } = await keyedHost()
    sources.installOn = { id: 4242777, login: 'sample-org' }
    const added = await trip(api, 'github', { addAccess: { workspace: 'sample-org' } })
    const redeemed = await added.redeem()
    expect((redeemed.json as { install: string }).install).toBe('installed')
    const state = (await api.call('GET', '/v1/connector/github/state')).json as {
      accounts: { userId: string; installations: string[] }[]
      installations: { installationId: string; accountLogin: string }[]
    }
    expect(state.installations).toContainEqual({
      installationId: '4242777',
      accountLogin: 'sample-org',
      repositories: null
    })
    expect(state.accounts[0]).toMatchObject({
      userId: '9900101',
      installations: expect.arrayContaining(['4242777'])
    })
    // A trip that names an installation the person already reaches goes straight back.
    const again = await trip(api, 'github', { addAccess: { workspace: 'sample-org' } })
    expect(((await again.redeem()).json as { install: string }).install).toBe('installed')
  })

  it('answers an install made on GitHub itself (no state) with a page, and an unknown state as expired', async () => {
    const direct = await fetch(
      `${worker.origin}/connect/github/setup?installation_id=4242778&setup_action=install`
    )
    expect(direct.status).toBe(200)
    expect(await direct.text()).toContain('Installed on GitHub')
    const unknown = await fetch(
      `${worker.origin}/connect/github/setup?installation_id=4242778&setup_action=install&state=not-a-trip`
    )
    expect(unknown.status).toBe(410)
    await unknown.body?.cancel()
  })

  it('hands a Linear login sealed to the desktop key and links the workspace', async () => {
    const { api } = await keyedHost()
    const key = createConnectLoginKey()
    const linear = await trip(api, 'linear', { loginKey: key.publicKey })
    const redeemed = ConnectorConnectRedeemSchema.parse((await linear.redeem()).json)
    expect(redeemed).toMatchObject({
      identity: {
        userId: 'linear-user-1',
        name: 'Sam Sample',
        handle: 'sam',
        email: 'sam@example.test'
      },
      workspace: { id: 'org-fixture-1', name: 'Sample Org', urlKey: 'sample' },
      install: 'needs_admin'
    })
    const login = openConnectLogin(key, redeemed.sealedLogin!)
    expect(login).toMatchObject({
      refreshToken: 'lin_refresh_sample',
      clientId: 'linear-client-id'
    })
    expect(login?.accessToken).toMatch(/^lin_oauth_/)
    // Another key opens nothing.
    expect(openConnectLogin(createConnectLoginKey(), redeemed.sealedLogin!)).toBeNull()
    const state = (await api.call('GET', '/v1/connector/linear/state')).json as {
      workspaces: Record<string, unknown>[]
    }
    expect(state.workspaces).toEqual([
      {
        workspaceId: 'org-fixture-1',
        name: 'Sample Org',
        urlKey: 'sample',
        installed: false,
        userId: 'linear-user-1',
        userName: 'sam',
        defaultBotId: null
      }
    ])
    expect(
      (
        await api.call('PUT', '/v1/connector/linear/workspaces/org-fixture-1/default-bot', {
          v: 1,
          botId: 'bot-9'
        })
      ).status
    ).toBe(204)
    expect(
      (
        (await api.call('GET', '/v1/connector/linear/state')).json as {
          workspaces: { defaultBotId: string }[]
        }
      ).workspaces[0]!.defaultBotId
    ).toBe('bot-9')
    expect((await api.call('DELETE', '/v1/connector/linear/workspaces/org-fixture-1')).status).toBe(
      204
    )
    expect(
      ((await api.call('GET', '/v1/connector/linear/state')).json as { workspaces: unknown[] })
        .workspaces
    ).toEqual([])
  })

  it('refuses a Linear guest as not_a_member', async () => {
    const { api } = await keyedHost()
    sources.linear.viewer.guest = true
    try {
      const linear = await trip(api, 'linear')
      expect(await linear.redeem()).toEqual({ status: 409, json: { error: 'not_a_member' } })
    } finally {
      sources.linear.viewer.guest = false
    }
  })

  it('signs in with Slack, lists the link and unlinks it', async () => {
    const { api } = await keyedHost()
    const slack = await trip(api, 'slack', { switchAccount: true })
    expect((await slack.redeem()).json).toEqual({
      identity: { userId: 'UFIXTURE1', name: 'Sam', handle: 'Sam' },
      workspace: { id: 'TFIXTURE1', name: 'Sample Team', urlKey: 'sample-team' },
      install: 'none'
    })
    const listed = (await api.call('GET', '/v1/connector/links')).json as {
      links: Record<string, unknown>[]
    }
    expect(listed.links).toEqual([
      expect.objectContaining({
        source: 'slack',
        workspaceId: 'TFIXTURE1',
        workspaceName: 'Sample Team',
        userId: 'UFIXTURE1',
        name: 'Sam'
      })
    ])
    expect((await api.call('DELETE', '/v1/connector/links/slack/TFIXTURE1/UFIXTURE1')).status).toBe(
      204
    )
    expect(await api.call('DELETE', '/v1/connector/links/slack/TFIXTURE1/UFIXTURE1')).toEqual({
      status: 404,
      json: { error: 'not_linked' }
    })
  })

  it('ends a trip without a loopback at an Open Orca link, and a new start voids the old trip', async () => {
    const { api } = await keyedHost()
    const old = (await api.call('POST', '/v1/connector/slack/connect', { v: 1 })).json as {
      authorizeUrl: string
    }
    const fresh = (await api.call('POST', '/v1/connector/slack/connect', { v: 1 })).json as {
      authorizeUrl: string
    }
    expect((await browse(old.authorizeUrl, () => false)).status).toBe(410)
    const landed = await browse(fresh.authorizeUrl, () => false)
    expect(landed.status).toBe(200)
    const link = /href="orca:\/\/slack\/link\?t=([A-Za-z0-9_-]{43})"/.exec(landed.text)
    expect(link).not.toBeNull()
    expect(
      (await api.call('POST', '/v1/connector/slack/connect/redeem', { v: 1, result: link![1] }))
        .status
    ).toBe(200)
  })
})

describe('a trip gives access only once its account redeems it (BAD-2304)', () => {
  const installationId = 4242951

  async function given(api: ReturnType<typeof hostApi>) {
    const links = ((await api.call('GET', '/v1/connector/links')).json as { links: unknown[] })
      .links
    const github = (await api.call('GET', '/v1/connector/github/state')).json as {
      accounts: unknown[]
      installations: unknown[]
    }
    const linear = (await api.call('GET', '/v1/connector/linear/state')).json as {
      workspaces: unknown[]
    }
    return {
      links,
      accounts: github.accounts,
      installations: github.installations,
      workspaces: linear.workspaces
    }
  }
  const nothing = { links: [], accounts: [], installations: [], workspaces: [] }

  /** How many private-repository comments of the installation reach the host. */
  async function hears(api: ReturnType<typeof hostApi>, rev: number): Promise<number> {
    await postGitHub(worker.origin, GITHUB_SECRET, 'issue_comment', {
      ...githubIssueComment('status?'),
      installation: { id: installationId },
      repository: { id: 7700951, full_name: 'trip-org/private-repo', private: true }
    })
    return (await api.poll(rev)).body!.deliveries.length
  }

  it.each(['github', 'linear', 'slack'])(
    'links and grants nothing for %s until the redeem',
    async (source) => {
      const saved = sources.github.installations
      sources.github.installations = [{ id: installationId, login: 'trip-org' }]
      sources.githubRepoAccess[String(installationId)] = [7700951]
      try {
        const { api } = await keyedHost()
        const other = await keyedHost()
        const rev = await api.hello([rule('gh', 'github', 'comment')])
        const finished = await trip(api, source)
        expect(await given(api)).toEqual(nothing)
        if (source === 'github') {
          expect(await hears(api, rev)).toBe(0)
        }
        expect(
          await other.api.call('POST', `/v1/connector/${source}/connect/redeem`, {
            v: 1,
            result: finished.result
          })
        ).toEqual({ status: 409, json: { error: 'wrong_account' } })
        expect(await given(api)).toEqual(nothing)
        expect(await given(other.api)).toEqual(nothing)
        expect((await finished.redeem()).status).toBe(200)
        expect((await given(api)).links).toHaveLength(1)
        if (source === 'github') {
          expect(await hears(api, rev)).toBe(1)
        }
      } finally {
        sources.github.installations = saved
      }
    }
  )

  it('takes the install return only from the browser that signed in, and grants at the redeem', async () => {
    const saved = { installations: sources.github.installations, installOn: sources.installOn }
    sources.github.installations = []
    sources.installOn = { id: installationId, login: 'trip-org' }
    try {
      const { api } = await keyedHost()
      const started = (
        await api.call('POST', '/v1/connector/github/connect', { v: 1, addAccess: {} })
      ).json as { authorizeUrl: string }
      const state = new URL(started.authorizeUrl).searchParams.get('state')!
      const install = await browse(started.authorizeUrl, (url) =>
        url.pathname.endsWith('/installations/new')
      )
      // The state of the sign-in link alone does not finish the trip.
      const guessed = await fetch(
        `${worker.origin}/connect/github/setup?installation_id=${installationId}&setup_action=install&state=${encodeURIComponent(state)}`
      )
      expect(guessed.status).toBe(410)
      expect(await guessed.text()).not.toContain('orca://')
      const landed = await browse(install.url.toString(), () => false)
      expect(landed.status).toBe(200)
      expect(await given(api)).toEqual(nothing)
      const result = /href="orca:\/\/github\/link\?t=([A-Za-z0-9_-]{43})"/.exec(landed.text)![1]
      const redeemed = await api.call('POST', '/v1/connector/github/connect/redeem', {
        v: 1,
        result
      })
      expect(redeemed).toMatchObject({
        status: 200,
        json: { install: 'installed', identity: { userId: '9900101' } }
      })
      expect((await given(api)).installations).toContainEqual({
        installationId: String(installationId),
        accountLogin: 'trip-org',
        repositories: null
      })
    } finally {
      sources.github.installations = saved.installations
      sources.installOn = saved.installOn
    }
  })

  it('keeps the first finished sign-in when two browsers finish one trip', async () => {
    const saved = sources.github.user
    try {
      const { api } = await keyedHost()
      const { authorizeUrl } = (await api.call('POST', '/v1/connector/github/connect', { v: 1 }))
        .json as { authorizeUrl: string }
      const [first, second] = [
        await browse(authorizeUrl, (url) => url.pathname === '/connect/github/callback'),
        await browse(authorizeUrl, (url) => url.pathname === '/connect/github/callback')
      ]
      const reached = Promise.withResolvers<void>()
      const held = Promise.withResolvers<void>()
      sources.holdGithubUser = { reached: reached.resolve, until: held.promise }
      const slow = browse(second.url.toString(), () => false)
      await reached.promise
      sources.holdGithubUser = null
      const done = await browse(first.url.toString(), () => false)
      sources.github.user = { id: 9900952, login: 'late-person', name: 'Late Person' }
      held.resolve()
      expect((await slow).status).toBe(410)
      const result = /link\?t=([A-Za-z0-9_-]{43})"/.exec(done.text)![1]
      expect(
        await api.call('POST', '/v1/connector/github/connect/redeem', { v: 1, result })
      ).toMatchObject({ status: 200, json: { identity: { userId: '9900101' } } })
      expect((await given(api)).links).toEqual([expect.objectContaining({ userId: '9900101' })])
    } finally {
      sources.github.user = saved
      sources.holdGithubUser = null
    }
  })

  it('names the account that gets the access on the page after the sign-in', async () => {
    const token = await new SignJWT({
      mid: 'm'.repeat(20),
      purpose: 'connector',
      github_id: '9900953',
      github_login: 'start-person',
      email: 'start@example.test',
      email_verified: true
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setIssuer('https://login.example.test')
      .setAudience('orca-connector')
      .setSubject('acct-start-person')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(signingKey)
    const api = hostApi(worker.origin, token)
    for (const loopback of [{}, { loopbackPort: 47_001, loopbackNonce: NONCE }]) {
      const { authorizeUrl } = (
        await api.call('POST', '/v1/connector/slack/connect', { v: 1, ...loopback })
      ).json as { authorizeUrl: string }
      const landed = await browse(authorizeUrl, (url) => url.host === '127.0.0.1:47001')
      expect(landed.text).toContain('The Blackfish account start-person will get this access')
    }
  })
})

describe('what each account hears (BAD-1917)', () => {
  // The triggers each host's hello lists: every comment, issue or message, in any place.
  const rules = [
    rule('gh', 'github', 'comment'),
    rule('lin', 'linear', 'issue_created'),
    rule('sl', 'slack', 'message')
  ]
  async function heard(api: ReturnType<typeof hostApi>, rev: number): Promise<string[]> {
    const polled = await api.poll(rev)
    const deliveries = polled.body!.deliveries as unknown as {
      deliveryId: string
      event: { place?: string; subject?: string }
    }[]
    if (deliveries.length > 0) {
      await api.ack(
        rev,
        deliveries.map((delivery) => ({
          deliveryId: delivery.deliveryId,
          step: 'done',
          result: { outcome: 'accepted' }
        }))
      )
    }
    return deliveries.map((delivery) => delivery.event.place ?? delivery.event.subject ?? '').sort()
  }

  it('gives an account only the private repositories, teams and channels its person sees; the owner hears all', async () => {
    const saved = {
      user: sources.github.user,
      installations: sources.github.installations,
      slack: sources.slack,
      org: sources.linear.organization,
      viewer: sources.linear.viewer
    }
    try {
      const owner = await keyedHost()
      const installation = 4242917
      expect(
        (
          await worker.admin('POST', '/admin/installations', {
            source: 'github',
            workspaceId: String(installation),
            workspaceName: 'scope-org',
            accountId: owner.accountId,
            ownerUserId: '9900500'
          })
        ).status
      ).toBe(200)
      sources.github.installations = [{ id: installation, login: 'scope-org' }]
      // Two people on one installation: one sees repository 7700401, the other 7700402.
      const alpha = await keyedHost()
      sources.github.user = { id: 9900501, login: 'alpha-dev', name: 'Alpha Dev' }
      sources.githubRepoAccess[String(installation)] = [7700401]
      expect((await (await trip(alpha.api, 'github')).redeem()).status).toBe(200)
      const beta = await keyedHost()
      sources.github.user = { id: 9900502, login: 'beta-dev', name: 'Beta Dev' }
      sources.githubRepoAccess[String(installation)] = [7700402]
      expect((await (await trip(beta.api, 'github')).redeem()).status).toBe(200)

      // Linear: alpha's person sees team T-ALPHA, beta's sees T-BETA, in one organization.
      sources.linear.organization = { id: 'org-scope-1', name: 'Scope Org', urlKey: 'scope' }
      expect(
        (
          await worker.admin('POST', '/admin/installations', {
            source: 'linear',
            workspaceId: 'org-scope-1',
            accountId: owner.accountId,
            ownerUserId: 'lin-owner-s',
            webhookSecret: LINEAR_SECRET
          })
        ).status
      ).toBe(200)
      sources.linear.viewer = { ...saved.viewer, id: 'lin-alpha' }
      sources.linearTeams = ['team-alpha']
      expect((await (await trip(alpha.api, 'linear')).redeem()).status).toBe(200)
      sources.linear.viewer = { ...saved.viewer, id: 'lin-beta' }
      sources.linearTeams = ['team-beta']
      expect((await (await trip(beta.api, 'linear')).redeem()).status).toBe(200)

      // Slack: both people are in the team; only alpha's is in the private channel GSECRET.
      expect(
        (
          await worker.admin('POST', '/admin/installations', {
            source: 'slack',
            workspaceId: 'TSCOPE1',
            accountId: owner.accountId,
            ownerUserId: 'UOWNERS'
          })
        ).status
      ).toBe(200)
      expect(
        (
          await worker.admin('PUT', '/admin/post-tokens', {
            source: 'slack',
            workspaceId: 'TSCOPE1',
            token: 'xoxb-sample-scope-token'
          })
        ).status
      ).toBe(204)
      sources.slack = {
        ...saved.slack,
        teamId: 'TSCOPE1',
        teamName: 'Scope Team',
        userId: 'UALPHA'
      }
      expect(
        (await (await trip(alpha.api, 'slack', { switchAccount: true })).redeem()).status
      ).toBe(200)
      sources.slack = { ...saved.slack, teamId: 'TSCOPE1', teamName: 'Scope Team', userId: 'UBETA' }
      expect((await (await trip(beta.api, 'slack', { switchAccount: true })).redeem()).status).toBe(
        200
      )
      sources.slackChannelMembers['GSECRET'] = ['UOWNERS', 'UALPHA']

      const revs = {
        owner: await owner.api.hello(rules),
        alpha: await alpha.api.hello(rules),
        beta: await beta.api.hello(rules)
      }
      const all = async () => ({
        owner: await heard(owner.api, revs.owner),
        alpha: await heard(alpha.api, revs.alpha),
        beta: await heard(beta.api, revs.beta)
      })

      const comment = (repoId: number, name: string, isPrivate: boolean) => ({
        ...githubIssueComment('status?'),
        installation: { id: installation },
        repository: { id: repoId, full_name: `scope-org/${name}`, private: isPrivate }
      })
      await postGitHub(
        worker.origin,
        GITHUB_SECRET,
        'issue_comment',
        comment(7700401, 'alpha-private', true)
      )
      await postGitHub(
        worker.origin,
        GITHUB_SECRET,
        'issue_comment',
        comment(7700402, 'beta-private', true)
      )
      await postGitHub(
        worker.origin,
        GITHUB_SECRET,
        'issue_comment',
        comment(7700403, 'nobodys-private', true)
      )
      await postGitHub(
        worker.origin,
        GITHUB_SECRET,
        'issue_comment',
        comment(7700404, 'open-source', false)
      )
      expect(await all()).toEqual({
        owner: [
          'scope-org/alpha-private',
          'scope-org/beta-private',
          'scope-org/nobodys-private',
          'scope-org/open-source'
        ],
        alpha: ['scope-org/alpha-private', 'scope-org/open-source'],
        beta: ['scope-org/beta-private', 'scope-org/open-source']
      })

      const issue = (teamId: string, name: string) => {
        const made = linearIssueCreated('Scoped')
        return {
          ...made,
          organizationId: 'org-scope-1',
          data: {
            ...made.data,
            id: `issue-${teamId}`,
            teamId,
            team: { id: teamId, key: name, name }
          }
        }
      }
      await postLinear(
        worker.origin,
        LINEAR_SECRET,
        issue('team-alpha', 'Alpha Team'),
        'lin-scope-1'
      )
      await postLinear(worker.origin, LINEAR_SECRET, issue('team-beta', 'Beta Team'), 'lin-scope-2')
      expect(await all()).toEqual({
        owner: ['Alpha Team', 'Beta Team'],
        alpha: ['Alpha Team'],
        beta: ['Beta Team']
      })

      const message = (eventId: string, channel: string, channelType: string) => ({
        type: 'event_callback',
        team_id: 'TSCOPE1',
        event_id: eventId,
        authorizations: [{ user_id: 'UAPPBOT' }],
        event: {
          type: 'message',
          user: 'UOWNERS',
          text: 'release at noon',
          channel,
          ts: `1700001${eventId.length}00.000100`,
          channel_type: channelType
        }
      })
      await postSlack(worker.origin, SLACK_SECRET, message('EvScope1', 'GSECRET', 'group'))
      await postSlack(worker.origin, SLACK_SECRET, message('EvScope22', 'CLOBBY', 'channel'))
      const slackHeard = await all()
      const threads = (list: string[]) => list.map((subject) => subject.split('.')[0])
      expect({
        owner: threads(slackHeard.owner),
        alpha: threads(slackHeard.alpha),
        beta: threads(slackHeard.beta)
      }).toEqual({
        owner: ['1700001800', '1700001900'],
        alpha: ['1700001800', '1700001900'],
        beta: ['1700001900']
      })
    } finally {
      Object.assign(sources.github, { user: saved.user, installations: saved.installations })
      sources.slack = saved.slack
      sources.linear.organization = saved.org
      sources.linear.viewer = saved.viewer
    }
  })
})

describe('bot conversations', () => {
  it('starts a GitHub conversation on a mention, continues it, and posts replies as the app, once', async () => {
    const owner = await keyedHost('acct_gh_owner', String(FIXTURE.installer.id))
    sources.github.installations.push({
      id: FIXTURE.installationId,
      login: FIXTURE.installer.login
    })
    expect(
      (await postGitHub(worker.origin, GITHUB_SECRET, 'installation', githubInstallationCreated()))
        .status
    ).toBe(200)
    const rev = await hello(owner.api, [
      bot([
        {
          source: 'github',
          workspaceId: String(FIXTURE.installationId),
          members: [String(FIXTURE.commenter.id)]
        }
      ])
    ])

    // Someone the owner did not add is not heard.
    const stranger = {
      ...githubIssueComment('@sample-app reviewer do my homework'),
      sender: { id: 1234567, login: 'stranger', type: 'User' }
    }
    expect(
      await (await postGitHub(worker.origin, GITHUB_SECRET, 'issue_comment', stranger)).json()
    ).toEqual({ ok: true, queued: 0, hosts: 1 })

    expect(
      (
        await postGitHub(
          worker.origin,
          GITHUB_SECRET,
          'issue_comment',
          githubIssueComment('@sample-app reviewer can you check the failing test?')
        )
      ).status
    ).toBe(200)
    const [start] = await pollUntil(owner.api, rev)
    expect(start).toMatchObject({
      kind: 'start',
      agent: 'claude',
      prompt: 'can you check the failing test?',
      mentioned: true,
      conversation: {
        source: 'github',
        externalId: `${FIXTURE.installationId}:${FIXTURE.repo.id}:17`
      },
      asker: {
        userId: String(FIXTURE.commenter.id),
        name: FIXTURE.commenter.login,
        role: 'member',
        place: { kind: 'issue', id: `${FIXTURE.repo.full_name}#17` }
      }
    })
    expect(JSON.parse(Buffer.from(start!.placeId as string, 'base64url').toString())).toEqual([
      'bot',
      'bot-1'
    ])
    expect(
      (
        await owner.api.ack(rev, [
          { deliveryId: start!.deliveryId, step: 'done', result: { outcome: 'accepted' } }
        ])
      ).status
    ).toBe(204)

    const reply = {
      v: 1,
      replyId: 'reply-1',
      conversation: start!.conversation,
      turnId: Date.now(),
      text: 'The test fails on a timezone.'
    }
    const posted = await owner.api.call('POST', '/v1/connector/replies', reply)
    expect(posted.status).toBe(200)
    expect(await owner.api.call('POST', '/v1/connector/replies', reply)).toEqual(posted)
    const comments = sources.posted.filter((entry) => entry.source === 'github')
    expect(comments).toEqual([
      {
        source: 'github',
        where: `${FIXTURE.repo.full_name}#17`,
        text: 'The test fails on a timezone.',
        auth: `Bearer ghs_installation_${FIXTURE.installationId}`
      }
    ])

    // A follow-up in the same issue without a mention continues it.
    expect(
      (
        await postGitHub(
          worker.origin,
          GITHUB_SECRET,
          'issue_comment',
          githubIssueComment('Thanks, can you fix it too?')
        )
      ).status
    ).toBe(200)
    const [send] = await pollUntil(owner.api, rev)
    expect(send).toMatchObject({
      kind: 'send',
      text: 'Thanks, can you fix it too?',
      conversation: start!.conversation,
      asker: { role: 'member' }
    })
    expect(send!.mentioned).toBeUndefined()

    // Another host may not answer this thread.
    const other = await keyedHost()
    await hello(other.api, [])
    expect(
      await other.api.call('POST', '/v1/connector/replies', { ...reply, replyId: 'reply-x' })
    ).toEqual({ status: 409, json: { error: 'not_this_hosts_thread' } })
  })

  it('takes a Slack mention once (app_mention and message) and posts the reply in its thread', async () => {
    const owner = await keyedHost()
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'slack',
          workspaceId: 'TCHAT1',
          accountId: owner.accountId,
          ownerUserId: 'UOWNER'
        })
      ).status
    ).toBe(200)
    expect(
      (
        await worker.admin('PUT', '/admin/post-tokens', {
          source: 'slack',
          workspaceId: 'TCHAT1',
          token: 'xoxb-sample-bot-token-0001'
        })
      ).status
    ).toBe(204)
    const rev = await hello(owner.api, [
      bot([{ source: 'slack', workspaceId: 'TCHAT1', members: ['UASKER'] }])
    ])
    const event = (type: string, eventId: string) => ({
      type: 'event_callback',
      team_id: 'TCHAT1',
      event_id: eventId,
      authorizations: [{ user_id: 'UAPPBOT' }],
      event: {
        type,
        user: 'UOWNER',
        text: '<@UAPPBOT> summarize this channel',
        channel: 'CROOM',
        ts: '1700000001.000100',
        channel_type: 'channel'
      }
    })
    expect((await postSlack(worker.origin, SLACK_SECRET, event('app_mention', 'Ev1'))).status).toBe(
      200
    )
    expect((await postSlack(worker.origin, SLACK_SECRET, event('message', 'Ev2'))).status).toBe(200)
    const got = await pollUntil(owner.api, rev)
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({
      kind: 'start',
      prompt: 'summarize this channel',
      asker: { role: 'owner', place: { kind: 'public_channel', id: 'CROOM' } }
    })
    const again = await owner.api.poll(rev)
    expect(again.body!.deliveries).toEqual([])
    const posted = await owner.api.call('POST', '/v1/connector/replies', {
      v: 1,
      replyId: 'slack-1',
      conversation: got[0]!.conversation,
      turnId: Date.now(),
      text: 'Here is the summary.'
    })
    expect(posted.status).toBe(200)
    expect(sources.posted.at(-1)).toEqual({
      source: 'slack',
      where: 'CROOM:1700000001.000100',
      text: 'Here is the summary.',
      auth: 'Bearer xoxb-sample-bot-token-0001'
    })
  })

  it('starts a Linear conversation from a comment mention and posts the reply as a comment', async () => {
    const owner = await keyedHost()
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-chat-1',
          accountId: owner.accountId,
          ownerUserId: 'linear-owner',
          webhookSecret: LINEAR_SECRET,
          mentionNames: ['sample-bot']
        })
      ).status
    ).toBe(200)
    expect(
      (
        await worker.admin('PUT', '/admin/post-tokens', {
          source: 'linear',
          workspaceId: 'org-chat-1',
          token: 'lin_app_sample_token_0001'
        })
      ).status
    ).toBe(204)
    const rev = await hello(owner.api, [
      bot([{ source: 'linear', workspaceId: 'org-chat-1', members: [] }])
    ])
    const comment = {
      action: 'create',
      type: 'Comment',
      organizationId: 'org-chat-1',
      url: 'https://linear.app/sample/issue/SMP-9/sample#comment-1',
      actor: { id: 'linear-owner', name: 'Olive', type: 'user' },
      data: {
        id: 'comment-1',
        body: '@sample-bot please triage',
        issueId: 'issue-9',
        issue: {
          id: 'issue-9',
          identifier: 'SMP-9',
          team: { id: 'team-1', key: 'SMP', name: 'Sample' }
        }
      }
    }
    expect((await postLinear(worker.origin, LINEAR_SECRET, comment, 'linear-chat-1')).status).toBe(
      200
    )
    const [start] = await pollUntil(owner.api, rev)
    expect(start).toMatchObject({
      kind: 'start',
      prompt: 'please triage',
      asker: { role: 'owner', place: { kind: 'issue', id: 'SMP-9' } }
    })
    expect(
      (
        await owner.api.call('POST', '/v1/connector/replies', {
          v: 1,
          replyId: 'lin-1',
          conversation: start!.conversation,
          turnId: Date.now(),
          text: 'Triaged.'
        })
      ).status
    ).toBe(200)
    expect(sources.posted.at(-1)).toEqual({
      source: 'linear',
      where: 'issue-9',
      text: 'Triaged.',
      auth: 'Bearer lin_app_sample_token_0001'
    })
  })
  it('starts a Linear conversation from a mention picked in the editor, which Linear stores as a profile link', async () => {
    const owner = await keyedHost()
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-chat-2',
          accountId: owner.accountId,
          ownerUserId: 'linear-owner',
          webhookSecret: LINEAR_SECRET,
          mentionNames: ['sample-bot']
        })
      ).status
    ).toBe(200)
    const rev = await hello(owner.api, [
      bot([{ source: 'linear', workspaceId: 'org-chat-2', members: [] }])
    ])
    const comment = (id: string, body: string) => ({
      action: 'create',
      type: 'Comment',
      organizationId: 'org-chat-2',
      url: `https://linear.app/sample/issue/SMP-${id}/sample#comment-${id}`,
      actor: { id: 'linear-owner', name: 'Olive', type: 'user' },
      data: {
        id: `comment-${id}`,
        body,
        issueId: `issue-${id}`,
        issue: {
          id: `issue-${id}`,
          identifier: `SMP-${id}`,
          team: { id: 'team-1', key: 'SMP', name: 'Sample' }
        }
      }
    })
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment(
            '21',
            '[@Sample Bot](<https://linear.app/sample/profiles/sample-bot>) please triage'
          ),
          'linear-chat-21'
        )
      ).status
    ).toBe(200)
    const [linked] = await pollUntil(owner.api, rev)
    expect(linked).toMatchObject({
      kind: 'start',
      prompt: 'please triage',
      asker: { role: 'owner', place: { kind: 'issue', id: 'SMP-21' } }
    })
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment('22', 'https://linear.app/sample/profiles/sample-bot summarize'),
          'linear-chat-22'
        )
      ).status
    ).toBe(200)
    const bare = (await pollUntil(owner.api, rev)).find(
      (delivery) => delivery.prompt === 'summarize'
    )
    expect(bare).toMatchObject({ kind: 'start', asker: { place: { kind: 'issue', id: 'SMP-22' } } })
    // Another person's profile link is not a mention of the app.
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment('23', 'ask https://linear.app/sample/profiles/sample-bottle'),
          'linear-chat-23'
        )
      ).status
    ).toBe(200)
    expect(
      (await owner.api.poll(rev)).body!.deliveries.filter(
        (delivery) => (delivery as { kind?: string }).kind === 'start'
      )
    ).toEqual([])
  })
})

describe('Linear agent sessions (BAD-1927)', () => {
  const team = { id: 'team-1', key: 'SMP', name: 'Sample' }
  async function linkedOrg(org: string, bots: unknown[]) {
    const owner = await keyedHost()
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: org,
          accountId: owner.accountId,
          ownerUserId: 'linear-owner',
          webhookSecret: LINEAR_SECRET,
          mentionNames: ['sample-app']
        })
      ).status
    ).toBe(200)
    expect(
      (
        await worker.admin('PUT', '/admin/post-tokens', {
          source: 'linear',
          workspaceId: org,
          token: `lin_app_token_${org}`
        })
      ).status
    ).toBe(204)
    return { owner, rev: await hello(owner.api, bots) }
  }
  const comment = (org: string, n: string, body: string) => ({
    action: 'create',
    type: 'Comment',
    organizationId: org,
    url: `https://linear.app/sample/issue/SMP-${n}/sample#comment-${n}`,
    actor: { id: 'linear-owner', name: 'Olive', type: 'user' },
    data: {
      id: `comment-${n}`,
      body,
      issueId: `issue-${n}`,
      issue: { id: `issue-${n}`, identifier: `SMP-${n}`, team }
    }
  })
  const session = (org: string, n: string, body: string, creator = 'linear-owner') => ({
    action: 'created',
    type: 'AgentSessionEvent',
    organizationId: org,
    appUserId: 'app-user-1',
    agentSession: {
      id: `session-${n}`,
      issue: {
        id: `issue-${n}`,
        identifier: `SMP-${n}`,
        title: 'Sample',
        url: `https://linear.app/sample/issue/SMP-${n}/sample`,
        teamId: team.id,
        team
      },
      comment: { id: `comment-${n}`, body },
      creator: { id: creator, name: 'Olive', email: 'olive@example.test' }
    }
  })
  const activitiesOf = (sessionId: string) =>
    sources.activities
      .filter((entry) => entry.sessionId === sessionId)
      .map(({ type, body, auth }) => ({ type, body, auth }))

  it('acknowledges a mention session at once, routes it once with its Comment, and answers it with the reply', async () => {
    const org = 'org-session-1'
    const { owner, rev } = await linkedOrg(org, [
      bot([{ source: 'linear', workspaceId: org, members: [] }])
    ])
    const body = '[@Sample App](<https://linear.app/sample/profiles/sample-app>) please triage'
    // The app's own webhook, signed with the app's secret; the organization's webhook with its own.
    expect(
      (await postLinear(worker.origin, LINEAR_APP_SECRET, session(org, '31', body))).status
    ).toBe(200)
    expect(activitiesOf('session-31')).toEqual([
      { type: 'thought', body: 'On it.', auth: `Bearer lin_app_token_${org}` }
    ])
    const starts = (await pollUntil(owner.api, rev)).filter((delivery) => delivery.kind === 'start')
    expect(starts).toHaveLength(1)
    // The host is done with it before the same comment's Comment webhook arrives: still not a second start.
    expect(
      (
        await owner.api.ack(rev, [
          { deliveryId: starts[0]!.deliveryId, step: 'done', result: { outcome: 'accepted' } }
        ])
      ).status
    ).toBe(204)
    expect((await postLinear(worker.origin, LINEAR_SECRET, comment(org, '31', body))).status).toBe(
      200
    )
    expect((await owner.api.poll(rev)).body!.deliveries).toEqual([])
    expect(starts[0]).toMatchObject({
      prompt: 'please triage',
      asker: { role: 'owner', place: { kind: 'issue', id: 'SMP-31' } }
    })
    const before = sources.posted.length
    expect(
      (
        await owner.api.call('POST', '/v1/connector/replies', {
          v: 1,
          replyId: 'session-reply-1',
          conversation: starts[0]!.conversation,
          turnId: Date.now(),
          text: 'Triaged.'
        })
      ).status
    ).toBe(200)
    expect(activitiesOf('session-31').at(-1)).toEqual({
      type: 'response',
      body: 'Triaged.',
      auth: `Bearer lin_app_token_${org}`
    })
    expect(sources.posted.length).toBe(before)
    // The session is answered: the next reply on the issue is a comment again.
    expect(
      (
        await owner.api.call('POST', '/v1/connector/replies', {
          v: 1,
          replyId: 'session-reply-2',
          conversation: starts[0]!.conversation,
          turnId: Date.now(),
          text: 'One more thing.'
        })
      ).status
    ).toBe(200)
    expect(sources.posted.at(-1)).toMatchObject({
      source: 'linear',
      where: 'issue-31',
      text: 'One more thing.'
    })
    expect(activitiesOf('session-31')).toHaveLength(2)
  })

  it('answers a session nobody takes instead of leaving it waiting', async () => {
    const org = 'org-session-2'
    await linkedOrg(org, [bot([{ source: 'linear', workspaceId: org, members: [] }])])
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_APP_SECRET,
          session(org, '41', '@sample-app hello', 'linear-stranger')
        )
      ).status
    ).toBe(200)
    expect(activitiesOf('session-41').map((entry) => entry.type)).toEqual(['thought', 'response'])
  })

  it('asks the router bot, else the bot named like the app, when the word after the mention is not a handle', async () => {
    const org = 'org-session-3'
    const rows = [{ source: 'linear', workspaceId: org, members: [] }]
    const { owner, rev } = await linkedOrg(org, [
      bot(rows),
      bot(rows, { id: 'bot-app', name: 'Sample App', handle: 'sample-app' }),
      bot(rows, { id: 'bot-router', name: 'Router', handle: 'dispatcher' })
    ])
    const placeOf = (botId: string) =>
      Buffer.from(JSON.stringify(['bot', botId])).toString('base64url')
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment(org, '51', '@sample-app live check, answer pong')
        )
      ).status
    ).toBe(200)
    const [routed] = await pollUntil(owner.api, rev)
    expect(routed).toMatchObject({
      kind: 'start',
      prompt: 'live check, answer pong',
      placeId: placeOf('bot-router')
    })
    // A named handle still wins.
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment(org, '52', '@sample-app reviewer look at this')
        )
      ).status
    ).toBe(200)
    const [named] = await pollUntil(owner.api, rev)
    expect(named).toMatchObject({
      kind: 'start',
      prompt: 'look at this',
      placeId: placeOf('bot-1')
    })
    const done = (delivery: Record<string, unknown>) => ({
      deliveryId: delivery.deliveryId,
      step: 'done',
      result: { outcome: 'accepted' }
    })
    expect((await owner.api.ack(rev, [done(routed!), done(named!)])).status).toBe(204)
    // Without a router, the bot named like the app.
    const rev2 = await hello(owner.api, [
      bot(rows),
      bot(rows, { id: 'bot-app', name: 'Sample App', handle: 'sample-app' })
    ])
    expect(
      (await postLinear(worker.origin, LINEAR_SECRET, comment(org, '53', '@sample-app live check')))
        .status
    ).toBe(200)
    const [byApp] = await pollUntil(owner.api, rev2)
    expect(byApp).toMatchObject({
      kind: 'start',
      prompt: 'live check',
      placeId: placeOf('bot-app')
    })
  })

  it('names the handles to use when a mention could mean several bots, and never answers its own note', async () => {
    const org = 'org-session-4'
    const rows = [{ source: 'linear', workspaceId: org, members: [] }]
    const { owner, rev } = await linkedOrg(org, [
      bot(rows),
      bot(rows, { id: 'bot-2', name: 'Writer', handle: 'writer' })
    ])
    expect(
      (
        await postLinear(
          worker.origin,
          LINEAR_SECRET,
          comment(org, '61', '@sample-app what changed?')
        )
      ).status
    ).toBe(200)
    const note = sources.posted.at(-1)!
    expect(note).toMatchObject({
      source: 'linear',
      where: 'issue-61',
      auth: `Bearer lin_app_token_${org}`
    })
    expect(note.text).toBe(
      'Which bot? Mention me with a bot\'s handle first, like "reviewer <what to do>". Bots here: reviewer, writer.'
    )
    expect((await owner.api.poll(rev)).body!.deliveries).toEqual([])
    // An app's comment comes back as a webhook: not a message, so nothing more is posted. Linear
    // names an app user as a user whose email is on oauthapp.linear.app, or marks botActor.
    const posted = sources.posted.length
    const own = comment(org, '61', '@sample-app reviewer, as the app')
    expect(
      (
        await postLinear(worker.origin, LINEAR_SECRET, {
          ...own,
          data: { ...own.data, id: 'comment-61b', botActor: 'app' }
        })
      ).status
    ).toBe(200)
    const appUser = {
      ...comment(org, '61', '@sample-app what changed? (written by another app)'),
      actor: {
        id: 'app-user-9',
        name: 'Other App',
        type: 'user',
        email: 'f00d@oauthapp.linear.app'
      }
    }
    expect(
      (
        await postLinear(worker.origin, LINEAR_SECRET, {
          ...appUser,
          data: { ...appUser.data, id: 'comment-61c' }
        })
      ).status
    ).toBe(200)
    expect(sources.posted.length).toBe(posted)
    expect((await owner.api.poll(rev)).body!.deliveries).toEqual([])
  })
})

describe('bot shares', () => {
  const ownerKey = Buffer.alloc(32, 1).toString('base64')
  const deviceKey = Buffer.alloc(32, 2).toString('base64')
  const sealKey = Buffer.alloc(32, 3).toString('base64')

  it('lists, accepts, offers, holds and declines a shared bot, and a phone reads its held states', async () => {
    const owner = await keyedHost()
    const teammate = await keyedHost('acct_teammate')
    const shared = bot([], {
      sharedWith: [{ shareId: 'share-1', accountId: 'acct_teammate' }],
      botPurpose: 'Reviews pull requests'
    })
    const rev = (
      await owner.api.call('PUT', '/v1/connector/hello', {
        ...helloBody([], ['trigger', 'bots.shares']),
        ownerName: 'Olive',
        hostKey: ownerKey,
        bots: [shared]
      })
    ).json as { helloRev: number; features: string[] }
    expect(rev.features).toContain('bots.shares')

    const mine = ConnectorSharesMineSchema.parse(
      (await teammate.api.call('GET', '/v1/shares/mine')).json
    )
    expect(mine.shares).toEqual([
      {
        shareId: 'share-1',
        botId: 'bot-1',
        botName: 'Reviewer',
        ownerName: 'Olive',
        hostOnline: false,
        state: 'needs-accept',
        botPurpose: 'Reviews pull requests',
        hostKey: ownerKey,
        held: []
      }
    ])
    // Nobody else sees it.
    expect(
      ((await owner.api.call('GET', '/v1/shares/mine')).json as { shares: unknown[] }).shares
    ).toEqual([])
    expect(
      await (
        await keyedHost()
      ).api.call('POST', '/v1/shares/share-1/accept', { v: 1, devicePublicKey: deviceKey, sealKey })
    ).toEqual({ status: 404, json: { error: 'unknown_share' } })

    expect(
      await teammate.api.call('POST', '/v1/shares/share-1/accept', {
        v: 1,
        devicePublicKey: deviceKey,
        sealKey,
        deviceName: 'Phone'
      })
    ).toEqual({ status: 202, json: { status: 'queued' } })
    const [accept] = await pollUntil(owner.api, rev.helloRev)
    expect(accept).toMatchObject({
      kind: 'share_accept',
      shareId: 'share-1',
      botId: 'bot-1',
      accountId: 'acct_teammate',
      devicePublicKey: deviceKey,
      sealKey,
      conversation: { source: 'orca', externalId: 'share-1' }
    })
    await owner.api.ack(rev.helloRev, [
      { deliveryId: accept!.deliveryId, step: 'done', result: { outcome: 'accepted' } }
    ])
    expect(
      (
        await owner.api.call('PUT', '/v1/connector/bots/bot-1/shares/share-1/offer', {
          v: 1,
          devicePublicKey: deviceKey,
          sealedOffer: 'sealed-offer-text'
        })
      ).status
    ).toBe(204)
    const ready = ConnectorSharesMineSchema.parse(
      (await teammate.api.call('GET', '/v1/shares/mine')).json
    ).shares[0]!
    expect(ready).toMatchObject({
      state: 'ready',
      hostOnline: true,
      offers: [{ devicePublicKey: deviceKey, sealedOffer: 'sealed-offer-text' }]
    })

    // A held message goes to the host; the phone's credential reads its state.
    const credential = 'phone-share-credential-sample-0001'
    const credentialHash = createHash('sha256').update(credential).digest('base64url')
    expect(
      (
        await owner.api.call('PUT', '/v1/connector/bots/bot-1/shares/share-1/devices/phone-1', {
          v: 1,
          credentialHash
        })
      ).status
    ).toBe(204)
    const phone = hostApi(worker.origin, credential)
    expect(
      await phone.call('POST', '/v1/shares/share-1/messages', {
        v: 1,
        clientMessageId: 'msg-1',
        sealed: 'sealed-words'
      })
    ).toEqual({ status: 200, json: { status: 'held' } })
    expect(
      await teammate.api.call('POST', '/v1/shares/share-1/messages', {
        v: 1,
        clientMessageId: 'msg-1',
        sealed: 'sealed-words'
      })
    ).toEqual({ status: 200, json: { status: 'duplicate' } })
    const [held] = await pollUntil(owner.api, rev.helloRev)
    expect(held).toMatchObject({
      kind: 'share_send',
      shareId: 'share-1',
      clientMessageId: 'msg-1',
      sealed: 'sealed-words',
      accountId: 'acct_teammate'
    })
    expect((await phone.call('GET', '/v1/shares/share-1/messages')).json).toEqual({
      v: 1,
      held: [{ clientMessageId: 'msg-1', state: 'waiting' }]
    })
    await owner.api.ack(rev.helloRev, [
      { deliveryId: held!.deliveryId, step: 'done', result: { outcome: 'accepted' } }
    ])
    expect((await phone.call('GET', '/v1/shares/share-1/messages')).json).toEqual({
      v: 1,
      held: [{ clientMessageId: 'msg-1', state: 'delivered' }]
    })
    expect((await phone.call('GET', '/v1/shares/share-2/messages')).status).toBe(404)

    expect(await teammate.api.call('POST', '/v1/shares/share-1/decline', { v: 1 })).toEqual({
      status: 200,
      json: { status: 'declined' }
    })
    const [declined] = await pollUntil(owner.api, rev.helloRev)
    expect(declined).toMatchObject({
      kind: 'share_declined',
      shareId: 'share-1',
      accountId: 'acct_teammate'
    })
    expect(
      ((await teammate.api.call('GET', '/v1/shares/mine')).json as { shares: unknown[] }).shares
    ).toEqual([])
  })

  it('resolves an invite sent to a verified email when its person signs in', async () => {
    const owner = await keyedHost()
    const rev = (
      await owner.api.call('PUT', '/v1/connector/hello', {
        ...helloBody([], ['trigger', 'bots.shares']),
        hostKey: ownerKey,
        bots: [bot([], { sharedWith: [{ shareId: 'share-mail', email: 'pat@example.test' }] })]
      })
    ).json as { helloRev: number }
    const token = await new SignJWT({
      purpose: 'connector',
      mid: 'mid-pppppppppppppppp',
      email: 'pat@example.test',
      email_verified: true
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setIssuer('https://login.example.test')
      .setAudience('orca-connector')
      .setSubject('acct_pat')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(signingKey)
    const invited = hostApi(worker.origin, token)
    const mine = ConnectorSharesMineSchema.parse(
      (await invited.call('GET', '/v1/shares/mine')).json
    )
    expect(mine.shares.map((share) => share.shareId)).toEqual(['share-mail'])
    const [resolved] = await pollUntil(owner.api, rev.helloRev)
    expect(resolved).toMatchObject({
      kind: 'share_resolved',
      shareId: 'share-mail',
      email: 'pat@example.test',
      accountId: 'acct_pat'
    })
  })

  // BAD-1987: a share sent to a GitHub login, with no email, resolves to the account that signs in
  // with that login (any case); another login never sees it.
  it('resolves a share sent to a GitHub login when that login signs in', async () => {
    const owner = await keyedHost()
    const rev = (
      await owner.api.call('PUT', '/v1/connector/hello', {
        ...helloBody([], ['trigger', 'bots.shares']),
        hostKey: ownerKey,
        bots: [bot([], { sharedWith: [{ shareId: 'share-login', githubLogin: 'quinn-sample' }] })]
      })
    ).json as { helloRev: number }
    const tokenFor = (
      sub: string,
      login: string,
      githubId: string,
      extra: Record<string, unknown> = {}
    ) =>
      new SignJWT({
        purpose: 'connector',
        mid: `mid-${sub.padEnd(16, 'q')}`,
        github_id: githubId,
        github_login: login,
        ...extra
      })
        .setProtectedHeader({ alg: 'ES256', kid: 'test' })
        .setIssuer('https://login.example.test')
        .setAudience('orca-connector')
        .setSubject(sub)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(signingKey)
    const stranger = hostApi(
      worker.origin,
      await tokenFor('acct_other', 'quinn-sample-2', '7002', {
        email: 'quinn@example.test',
        email_verified: true
      })
    )
    expect(
      ConnectorSharesMineSchema.parse((await stranger.call('GET', '/v1/shares/mine')).json).shares
    ).toEqual([])
    const invited = hostApi(worker.origin, await tokenFor('acct_quinn', 'Quinn-Sample', '7001'))
    const mine = ConnectorSharesMineSchema.parse(
      (await invited.call('GET', '/v1/shares/mine')).json
    )
    expect(mine.shares.map((share) => share.shareId)).toEqual(['share-login'])
    const [resolved] = await pollUntil(owner.api, rev.helloRev)
    // No verified email: the account's GitHub no-reply address stands in.
    expect(resolved).toMatchObject({
      kind: 'share_resolved',
      shareId: 'share-login',
      email: '7001+quinn-sample@users.noreply.github.com',
      githubLogin: 'quinn-sample',
      accountId: 'acct_quinn'
    })
    expect(ConnectorDeliverySchema.safeParse(resolved).success).toBe(true)
    // Once it is theirs, the next hello naming the account keeps it theirs alone.
    await owner.api.call('PUT', '/v1/connector/hello', {
      ...helloBody([], ['trigger', 'bots.shares']),
      hostKey: ownerKey,
      bots: [bot([], { sharedWith: [{ shareId: 'share-login', accountId: 'acct_quinn' }] })]
    })
    expect(
      ConnectorSharesMineSchema.parse(
        (await invited.call('GET', '/v1/shares/mine')).json
      ).shares.map((share) => share.shareId)
    ).toEqual(['share-login'])
    expect(
      ConnectorSharesMineSchema.parse((await stranger.call('GET', '/v1/shares/mine')).json).shares
    ).toEqual([])
  })
})

describe('Linear app-user install (BAD-1927)', () => {
  const lastLinearAuth = () =>
    sources.calls.findLast((entry) => entry.path === '/linapi/graphql')?.auth

  it('installs the app as an app user from a single-use admin link and keeps its refreshable token for posting', async () => {
    const saved = sources.linear.organization
    sources.linear.organization = { id: 'org-app-1', name: 'App Org', urlKey: 'apporg' }
    sources.linearTokenSeconds = 60
    try {
      const owner = await keyedHost('acct_linear_app')
      expect(
        (await worker.admin('POST', '/admin/linear/app-install', { workspaceId: 'org-app-1' }))
          .status
      ).toBe(404)
      expect(
        (
          await worker.admin('POST', '/admin/installations', {
            source: 'linear',
            workspaceId: 'org-app-1',
            accountId: owner.accountId,
            ownerUserId: 'lin-o'
          })
        ).status
      ).toBe(200)
      const started = await worker.admin('POST', '/admin/linear/app-install', {
        workspaceId: 'org-app-1'
      })
      expect(started.status).toBe(200)
      const { authorizeUrl } = started.json as { authorizeUrl: string }
      const asked = new URL(authorizeUrl)
      expect(Object.fromEntries(asked.searchParams)).toMatchObject({
        client_id: 'linear-client-id',
        actor: 'app',
        scope: 'read,write,app:mentionable',
        response_type: 'code',
        code_challenge_method: 'S256',
        redirect_uri: `${worker.origin}/connect/linear/callback`
      })

      const landed = await browse(authorizeUrl, () => false)
      expect(landed.status).toBe(200)
      expect(landed.text).toContain('Installed in App Org')
      // The link is spent.
      expect((await browse(authorizeUrl, () => false)).status).toBe(410)

      // The token expires within the refresh margin, so the first use refreshes it, and the next
      // reuses the refreshed one.
      expect(
        (await owner.api.call('GET', '/v1/connector/linear/workspaces/org-app-1/members?q=a'))
          .status
      ).toBe(200)
      expect(sources.linearRefreshes).toBe(1)
      expect(lastLinearAuth()).toBe('Bearer lin_oauth_refreshed_1')
      expect(
        (await owner.api.call('GET', '/v1/connector/linear/workspaces/org-app-1/members?q=a'))
          .status
      ).toBe(200)
      expect(sources.linearRefreshes).toBe(1)
      expect(lastLinearAuth()).toBe('Bearer lin_oauth_refreshed_1')

      // The operator reads who the stored token posts as, through the same token path.
      const viewer = await worker.admin('GET', '/admin/linear/workspaces/org-app-1/viewer')
      expect(viewer).toEqual({
        status: 200,
        json: {
          id: 'linear-user-1',
          name: 'Sam Sample',
          displayName: 'sam',
          app: false,
          organization: { id: 'org-app-1', name: 'App Org' }
        }
      })
      expect(lastLinearAuth()).toBe('Bearer lin_oauth_refreshed_1')
      expect(JSON.stringify(viewer.json)).not.toContain('lin_oauth')
    } finally {
      sources.linear.organization = saved
      sources.linearTokenSeconds = 86_400
    }
  })

  it('keeps nothing when the app is installed in another organization than the link was for', async () => {
    const owner = await keyedHost('acct_linear_app_other')
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-app-2',
          accountId: owner.accountId,
          ownerUserId: 'lin-o'
        })
      ).status
    ).toBe(200)
    const { authorizeUrl } = (
      await worker.admin('POST', '/admin/linear/app-install', { workspaceId: 'org-app-2' })
    ).json as { authorizeUrl: string }
    const landed = await browse(authorizeUrl, () => false)
    expect(landed.status).toBe(409)
    expect(landed.text).toContain('Installed in another workspace')
    expect(
      await owner.api.call('GET', '/v1/connector/linear/workspaces/org-app-2/members?q=a')
    ).toEqual({ status: 503, json: { error: 'source_unavailable' } })
    expect(await worker.admin('GET', '/admin/linear/workspaces/org-app-2/viewer')).toMatchObject({
      status: 503,
      json: { error: 'source_unavailable' }
    })
  })

  it('says which OAuth error Linear refused the code exchange with, and keeps nothing', async () => {
    const owner = await keyedHost('acct_linear_app_refused')
    expect(
      (
        await worker.admin('POST', '/admin/installations', {
          source: 'linear',
          workspaceId: 'org-app-3',
          accountId: owner.accountId,
          ownerUserId: 'lin-o'
        })
      ).status
    ).toBe(200)
    const { authorizeUrl } = (
      await worker.admin('POST', '/admin/linear/app-install', { workspaceId: 'org-app-3' })
    ).json as { authorizeUrl: string }
    sources.linearTokenError = 'invalid_client'
    try {
      const landed = await browse(authorizeUrl, () => false)
      expect(landed.status).toBe(502)
      expect(landed.text).toContain('/oauth/token answered 400 invalid_client')
      expect(landed.text).not.toContain('sample refusal')
    } finally {
      sources.linearTokenError = null
    }
    expect(
      await owner.api.call('GET', '/v1/connector/linear/workspaces/org-app-3/members?q=a')
    ).toEqual({ status: 503, json: { error: 'source_unavailable' } })
  })

  it('leaves a connect trip on the same callback as it was', async () => {
    const { api } = await keyedHost()
    const { redeem } = await trip(api, 'linear')
    expect((await redeem()).status).toBe(200)
  })
})
