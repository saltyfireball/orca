// BAD-1957: sign-in by invite, in workerd. An owner (on the allow-list) invites by GitHub login, id or
// email; the invited person gets in through GitHub and stays in until the invite is revoked. Strangers,
// unverified emails, expired and revoked invites stay out, and only an owner may invite.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { follow, pkce } from './browser'
import { startLoginWorker, type FakeGitHubUser, type LoginWorker } from './harness'
import { postJson, signInAs, type SessionAnswer } from './sign-in'

const OWNER = { id: 5101, login: 'octo-owner', email: 'owner@example.com' }
const FRIEND = { id: 5201, login: 'Pat-Example', email: 'pat@example.com' }
const STRANGER = { id: 5301, login: 'no-invite-here', email: 'nobody@example.com' }

let worker: LoginWorker
let owner: SessionAnswer

beforeAll(async () => {
  worker = await startLoginWorker({ allowedUsers: `${OWNER.login}, id:5999` })
  owner = await signInAs(worker, OWNER)
})
afterAll(async () => {
  await worker?.close()
})
beforeEach(async () => {
  await worker.db.prepare('DELETE FROM login_invites').run()
})

type InviteView = { id: string; invitee: string; status: string; acceptedLogin: string | null }

async function invite(invitee: string, token = owner.accessToken, extra: Record<string, unknown> = {}) {
  return postJson(worker, '/v1/invites', { invitee, ...extra }, token)
}

async function made(invitee: string, extra: Record<string, unknown> = {}): Promise<InviteView> {
  const response = await invite(invitee, owner.accessToken, extra)
  expect(response.status).toBe(201)
  return ((await response.json()) as { invite: InviteView }).invite
}

async function list(token = owner.accessToken): Promise<InviteView[]> {
  const response = await fetch(`${worker.url}/v1/invites`, { headers: { authorization: `Bearer ${token}` } })
  expect(response.status).toBe(200)
  return ((await response.json()) as { invites: InviteView[] }).invites
}

/** The GitHub return for `user`: a code for the app, or the page that says no. */
async function githubReturn(user: FakeGitHubUser): Promise<{ code: string | null; status: number; page: string }> {
  worker.github.user = user
  const url = new URL(`${worker.url}/v1/desktop/auth/authorize`)
  url.search = new URLSearchParams({
    client_id: 'orca-desktop',
    response_type: 'code',
    redirect_uri: 'http://127.0.0.1:53113/auth/callback',
    nonce: 'n',
    state: 's',
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256'
  }).toString()
  const landing = await follow(url.toString(), (target) => target.port === '53113')
  const code = landing.url.includes(':53113') ? new URL(landing.url).searchParams.get('code') : null
  return { code, status: landing.response.status, page: code ? '' : await landing.response.text() }
}

describe('who gets in', () => {
  it('a stranger gets the page that says to ask for an invite, and no account', async () => {
    const answer = await githubReturn(STRANGER)
    expect(answer.code).toBeNull()
    expect(answer.status).toBe(403)
    expect(answer.page).toContain('Not open yet')
    expect(answer.page).toContain('Ask the person who uses Blackfish to invite your GitHub name or email')
    const row = await worker.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE github_id = ?').bind(STRANGER.id).first<{ n: number }>()
    expect(row?.n).toBe(0)
  })

  it('an invite by GitHub login (any case, a leading @) lets them in and records the account', async () => {
    const made1 = await made('@pat-example')
    expect(made1.invitee).toBe('pat-example')
    const session = await signInAs(worker, FRIEND)
    expect(session.cloud.email).toBe(FRIEND.email)
    // An invited account may share bots too, on the session and on every refresh.
    const flags = { 'relay.use': true, 'bots.teamSharing': true, 'connector.hostKey': true }
    expect((session as unknown as { capabilities: { flags: unknown } }).capabilities.flags).toEqual(flags)
    const refreshed = await postJson(worker, '/v1/desktop/auth/refresh', { refreshToken: session.refreshToken })
    expect(((await refreshed.json()) as { capabilities: { flags: unknown } }).capabilities.flags).toEqual(flags)
    const [row] = await list()
    expect(row).toMatchObject({ id: made1.id, status: 'accepted', acceptedLogin: FRIEND.login })
  })

  it('an invite by numeric id lets them in', async () => {
    await made(`id:${FRIEND.id}`)
    expect((await githubReturn(FRIEND)).code).toBeTruthy()
  })

  it('an invite by any verified email lets them in, an unverified one does not', async () => {
    await made('Side@Example.com')
    const verified = { ...FRIEND, id: 5202, login: 'second-friend', otherEmails: [{ email: 'side@example.com', verified: true }] }
    expect((await githubReturn(verified)).code).toBeTruthy()

    await made('unchecked@example.com')
    const unverified = { ...FRIEND, id: 5203, login: 'third-friend', otherEmails: [{ email: 'unchecked@example.com', verified: false }] }
    const refused = await githubReturn(unverified)
    expect(refused.code).toBeNull()
    expect(refused.status).toBe(403)
  })

  it('an invite works only for the person it names: another person is refused and it stays theirs', async () => {
    const forA = await made('person-a@example.com')
    const byLogin = await made('person-a')
    const byId = await made('id:5401')
    // B: another login, id and primary email, holding A's address unverified.
    const personB = {
      id: 5402,
      login: 'person-b',
      email: 'person-b@example.com',
      otherEmails: [{ email: 'person-a@example.com', verified: false }]
    }
    const refused = await githubReturn(personB)
    expect(refused.code).toBeNull()
    expect(refused.status).toBe(403)
    const accountB = await worker.db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE github_id = ?').bind(personB.id).first<{ n: number }>()
    expect(accountB?.n).toBe(0)
    const pending = (await list()).filter((row) => [forA.id, byLogin.id, byId.id].includes(row.id))
    expect(pending.map((row) => row.status)).toEqual(['pending', 'pending', 'pending'])

    const personA = { id: 5401, login: 'person-a', email: 'person-a@example.com' }
    expect((await githubReturn(personA)).code).toBeTruthy()
    const used = (await list()).filter((row) => [forA.id, byLogin.id, byId.id].includes(row.id))
    expect(used.map((row) => [row.status, row.acceptedLogin])).toEqual([
      ['accepted', 'person-a'],
      ['accepted', 'person-a'],
      ['accepted', 'person-a']
    ])
  })

  it('an expired invite is refused', async () => {
    const pending = await made('late-friend')
    await worker.db.prepare('UPDATE login_invites SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, pending.id).run()
    expect((await githubReturn({ id: 5204, login: 'late-friend' })).code).toBeNull()
    expect((await list())[0]?.status).toBe('expired')
  })

  it('a revoked invite is refused', async () => {
    await made('gone-friend')
    const revoke = await postJson(worker, '/v1/invites/revoke', { invitee: 'Gone-Friend' }, owner.accessToken)
    expect(await revoke.json()).toEqual({ revoked: 1 })
    expect((await githubReturn({ id: 5205, login: 'gone-friend' })).code).toBeNull()
  })

  it('an accepted invite keeps them in after it would have expired, until it is revoked, which signs them out', async () => {
    const accepted = await made('kept-friend', { expiresInDays: 1 })
    const user = { id: 5206, login: 'kept-friend' }
    const session = await signInAs(worker, user)
    await worker.db.prepare('UPDATE login_invites SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, accepted.id).run()
    expect((await githubReturn(user)).code).toBeTruthy()

    const revoke = await postJson(worker, '/v1/invites/revoke', { id: accepted.id }, owner.accessToken)
    expect(await revoke.json()).toEqual({ revoked: 1 })
    expect((await postJson(worker, '/v1/desktop/auth/refresh', { refreshToken: session.refreshToken })).status).toBe(401)
    expect((await githubReturn(user)).code).toBeNull()
  })
})

describe('who may invite', () => {
  it('an invited account is not an owner: it cannot create, list or revoke invites', async () => {
    await made('helper-friend')
    const helper = await signInAs(worker, { id: 5207, login: 'helper-friend' })
    expect((await invite('someone-new', helper.accessToken)).status).toBe(403)
    const listed = await fetch(`${worker.url}/v1/invites`, { headers: { authorization: `Bearer ${helper.accessToken}` } })
    expect(listed.status).toBe(403)
    expect((await postJson(worker, '/v1/invites/revoke', { invitee: 'helper-friend' }, helper.accessToken)).status).toBe(403)
  })

  it('signed out is a 401, a bad invitee a 400, and the same person twice is one invite', async () => {
    expect((await invite('someone', '')).status).toBe(401)
    expect((await invite('not a login!')).status).toBe(400)
    const first = await made('twice-friend')
    const again = await invite('TWICE-friend')
    expect(again.status).toBe(200)
    expect(((await again.json()) as { invite: InviteView }).invite.id).toBe(first.id)
  })

  it('an owner on the list by id may invite', async () => {
    const byId = await signInAs(worker, { id: 5999, login: 'owner-by-id' })
    expect((await invite('from-id-owner', byId.accessToken)).status).toBe(201)
    expect((await list(byId.accessToken)).map((row) => row.invitee)).toEqual(['from-id-owner'])
  })
})

describe('rate limits', () => {
  it('the invite routes count against the account limit', async () => {
    const limited = await startLoginWorker({ allowedUsers: OWNER.login, rateLimits: { ACCOUNT_LIMIT: 4 } })
    try {
      // Start well inside a wall-clock minute: the binding counts per minute.
      const into = Date.now() % 60_000
      if (into > 40_000) {
        await new Promise((resolve) => setTimeout(resolve, 60_500 - into))
      }
      const session = await signInAs(limited, OWNER)
      const statuses: number[] = []
      for (let i = 0; i < 4; i++) {
        statuses.push((await postJson(limited, '/v1/invites', { invitee: `limit-friend-${i}` }, session.accessToken)).status)
      }
      expect(statuses).toContain(429)
      const refused = await postJson(limited, '/v1/invites', { invitee: 'limit-friend-x' }, session.accessToken)
      expect(refused.status).toBe(429)
      expect(refused.headers.get('retry-after')).toBe('60')
    } finally {
      await limited.close()
    }
  })
})
