// BAD-1893. A local stand-in for GitHub, Linear and Slack, as far as the connector Worker calls them:
// each one's OAuth sign-in (which approves at once as the configured person), who signed in, the
// GitHub App's install page and installation tokens, and posting a comment or message. Everything it
// was asked is recorded for the test to read. Made-up people and workspaces only.
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export type Posted = {
  source: 'github' | 'linear' | 'slack'
  where: string
  text: string
  auth: string
  blocks?: unknown
}

export type FakeSources = {
  origin: string
  // The Worker's vars that point it here, with the GitHub App's test key and client ids.
  vars: Record<string, string>
  github: {
    user: { id: number; login: string; name: string }
    installations: { id: number; login: string }[]
  }
  linear: {
    viewer: {
      id: string
      name: string
      displayName: string
      email: string
      active: boolean
      guest: boolean
    }
    organization: { id: string; name: string; urlKey: string }
  }
  slack: { userId: string; teamId: string; teamName: string; name: string }
  posted: Posted[]
  // BAD-1896: every request the Worker made (path, method, body), and what the stand-in holds.
  calls: { method: string; path: string; body: string; auth: string }[]
  reactions: { source: string; where: string; name: string; removed?: true }[]
  edited: { source: string; where: string; text: string | null }[]
  slackUsers: Record<string, { name: string; real_name: string }>
  linearUsers: { id: string; name: string; displayName: string; active: boolean; guest: boolean }[]
  // BAD-1927: how long the Linear tokens it hands out last (seconds), and how many it refreshed.
  linearTokenSeconds: number
  linearRefreshes: number
  // An OAuth error code the token endpoint refuses a code exchange with, when set.
  linearTokenError: string | null
  githubUsers: Record<string, { id: number; login: string; type: string }>
  // BAD-1927: the agent activities sent to Linear agent sessions.
  activities: { sessionId: string; type: string; body: string; auth: string }[]
  // BAD-1916: comments someone else wrote, by id: a GitHub one on owner/repo#number, a Linear one on an issue.
  othersGithubComments: Record<string, { where: string; login: string }>
  othersLinearComments: Record<string, { issue: string; userId: string }>
  // BAD-1917: what the signed-in person sees: repository ids per installation, Linear team ids, and
  // each Slack channel's members.
  githubRepoAccess: Record<string, number[]>
  linearTeams: string[]
  slackChannelMembers: Record<string, string[]>
  // Set once the Worker's origin is known: where the install page sends the browser back.
  setWorkerOrigin: (origin: string) => void
  // The install page installs the app on this account (GitHub's own choice in the real page).
  installOn: { id: number; login: string }
  // BAD-2300: pull requests by owner/repo#number; `mergeable` is what each next read answers (the last
  // one stays), null while GitHub works it out.
  githubPulls: Record<
    string,
    { state?: string; head: string; base: string; mergeable: (boolean | null)[] }
  >
  // BAD-2304: while set, GitHub's answer on who signed in waits: `reached` is called, then `until`.
  holdGithubUser: { reached: () => void; until: Promise<void> } | null
  stop: () => Promise<void>
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
    request.on('end', () => resolve(text))
  })
}

function send(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(body === undefined ? '' : JSON.stringify(body))
}

const redirect = (response: ServerResponse, location: string) => {
  response.writeHead(302, { location })
  response.end()
}

/** Verifies an RS256 JWT with the app's public key; its payload or null. */
function verifyAppJwt(token: string, publicPem: string): Record<string, unknown> | null {
  const [header, payload, signature] = token.split('.')
  if (!header || !payload || !signature) {
    return null
  }
  const ok = verify(
    'RSA-SHA256',
    Buffer.from(`${header}.${payload}`),
    createPublicKey(publicPem),
    Buffer.from(signature, 'base64url')
  )
  return ok
    ? (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>)
    : null
}

export async function startFakeSources(): Promise<FakeSources> {
  // GitHub hands an app its key as PKCS#1; the Worker must take it as GitHub gives it.
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privatePem = pair.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
  const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  let workerOrigin = ''
  const challenges = new Map<string, string>()
  const fake: FakeSources = {
    origin: '',
    vars: {},
    stop: async () => {},
    github: { user: { id: 9900101, login: 'octo-owner', name: 'Octo Owner' }, installations: [] },
    linear: {
      viewer: {
        id: 'linear-user-1',
        name: 'Sam Sample',
        displayName: 'sam',
        email: 'sam@example.test',
        active: true,
        guest: false
      },
      organization: { id: 'org-fixture-1', name: 'Sample Org', urlKey: 'sample' }
    },
    slack: { userId: 'UFIXTURE1', teamId: 'TFIXTURE1', teamName: 'Sample Team', name: 'Sam' },
    posted: [],
    calls: [],
    reactions: [],
    edited: [],
    slackUsers: {},
    linearUsers: [],
    linearTokenSeconds: 86_400,
    linearRefreshes: 0,
    linearTokenError: null,
    githubUsers: {},
    activities: [],
    othersGithubComments: {},
    othersLinearComments: {},
    githubRepoAccess: {},
    linearTeams: [],
    slackChannelMembers: {},
    setWorkerOrigin: (origin) => (workerOrigin = origin),
    installOn: { id: 4242001, login: 'octo-owner' },
    githubPulls: {},
    holdGithubUser: null
  }
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://fake')
      const path = url.pathname
      const body =
        request.method === 'POST' || request.method === 'PATCH' ? await readBody(request) : ''
      const auth = request.headers.authorization ?? ''
      fake.calls.push({ method: request.method ?? 'GET', path: `${path}${url.search}`, body, auth })
      if (extraRoutes(fake, request.method ?? 'GET', path, url, body, auth, response)) {
        return
      }
      const approve = () => {
        const code = `code-${Math.random().toString(36).slice(2)}`
        const challenge = url.searchParams.get('code_challenge')
        if (challenge) {
          challenges.set(code, challenge)
        }
        const back = new URL(url.searchParams.get('redirect_uri') ?? '')
        back.searchParams.set('code', code)
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        redirect(response, back.toString())
      }
      // GitHub
      if (path === '/gh/login/oauth/authorize') {
        return approve()
      }
      if (path === '/gh/login/oauth/access_token') {
        const sent = JSON.parse(body) as { client_id: string; client_secret: string; code: string }
        if (sent.client_id !== 'gh-client-id' || sent.client_secret !== 'gh-client-secret') {
          return send(response, 401, { error: 'bad_client' })
        }
        return send(response, 200, { access_token: `ghu_${sent.code}` })
      }
      if (path.startsWith('/gh/apps/') && path.endsWith('/installations/new')) {
        if (!fake.github.installations.some((row) => row.id === fake.installOn.id)) {
          fake.github.installations.push(fake.installOn)
        }
        const back = new URL(`${workerOrigin}/connect/github/setup`)
        back.searchParams.set('installation_id', String(fake.installOn.id))
        back.searchParams.set('setup_action', 'install')
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        return redirect(response, back.toString())
      }
      if (path === '/ghapi/user' && fake.holdGithubUser) {
        const { reached, until } = fake.holdGithubUser
        reached()
        await until
      }
      if (path === '/ghapi/user') {
        return auth.startsWith('Bearer ghu_')
          ? send(response, 200, fake.github.user)
          : send(response, 401, {})
      }
      if (path === '/ghapi/user/installations') {
        return auth.startsWith('Bearer ghu_')
          ? send(response, 200, {
              installations: fake.github.installations.map((row) => ({
                id: row.id,
                account: { login: row.login }
              }))
            })
          : send(response, 401, {})
      }
      const repos = /^\/ghapi\/user\/installations\/(\d+)\/repositories$/.exec(path)
      if (repos) {
        if (!auth.startsWith('Bearer ghu_')) {
          return send(response, 401, {})
        }
        const ids = fake.githubRepoAccess[repos[1]!] ?? []
        return send(response, 200, {
          total_count: ids.length,
          repositories: ids.map((repoId) => ({ id: repoId }))
        })
      }
      const tokenFor = /^\/ghapi\/app\/installations\/(\d+)\/access_tokens$/.exec(path)
      if (tokenFor && request.method === 'POST') {
        const claims = verifyAppJwt(auth.replace(/^Bearer /, ''), publicPem)
        if (!claims || claims.iss !== '424242') {
          return send(response, 401, { message: 'bad app jwt' })
        }
        return send(response, 201, {
          token: `ghs_installation_${tokenFor[1]}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString()
        })
      }
      const comment = /^\/ghapi\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(path)
      if (comment && request.method === 'POST') {
        if (!auth.startsWith('Bearer ghs_installation_')) {
          return send(response, 401, {})
        }
        fake.posted.push({
          source: 'github',
          where: `${comment[1]}/${comment[2]}#${comment[3]}`,
          text: (JSON.parse(body) as { body: string }).body,
          auth
        })
        return send(response, 201, { id: 5000 + fake.posted.length })
      }
      // Linear
      if (path === '/lin/oauth/authorize') {
        return approve()
      }
      if (path === '/linapi/oauth/token') {
        const sent = new URLSearchParams(body)
        if (sent.get('grant_type') === 'refresh_token') {
          if (sent.get('client_id') !== 'linear-client-id' || !sent.get('refresh_token')) {
            return send(response, 400, { error: 'invalid_grant' })
          }
          fake.linearRefreshes += 1
          return send(response, 200, {
            access_token: `lin_oauth_refreshed_${fake.linearRefreshes}`,
            refresh_token: `lin_refresh_${fake.linearRefreshes}`,
            expires_in: 86_400
          })
        }
        if (fake.linearTokenError) {
          return send(response, 400, {
            error: fake.linearTokenError,
            error_description: 'sample refusal'
          })
        }
        const challenge = challenges.get(sent.get('code') ?? '')
        const verifier = sent.get('code_verifier') ?? ''
        if (
          !challenge ||
          createHash('sha256').update(verifier).digest('base64url') !== challenge ||
          sent.get('client_id') !== 'linear-client-id'
        ) {
          return send(response, 400, { error: 'invalid_grant' })
        }
        return send(response, 200, {
          access_token: `lin_oauth_${sent.get('code')}`,
          refresh_token: 'lin_refresh_sample',
          expires_in: fake.linearTokenSeconds
        })
      }
      if (path === '/linapi/graphql') {
        const sent = JSON.parse(body) as {
          query: string
          variables?: { input?: { issueId: string; body: string } }
        }
        if (sent.query.includes('viewer')) {
          if (!auth.startsWith('Bearer lin_oauth_')) {
            return send(response, 401, {})
          }
          return send(response, 200, {
            data: {
              viewer: { ...fake.linear.viewer, organization: fake.linear.organization },
              organization: fake.linear.organization,
              teams: { nodes: fake.linearTeams.map((teamId) => ({ id: teamId })) }
            }
          })
        }
        if (sent.query.includes('commentCreate')) {
          fake.posted.push({
            source: 'linear',
            where: sent.variables?.input?.issueId ?? '',
            text: sent.variables?.input?.body ?? '',
            auth
          })
          return send(response, 200, {
            data: {
              commentCreate: { success: true, comment: { id: `comment-${fake.posted.length}` } }
            }
          })
        }
      }
      // Slack
      if (path === '/sl/openid/connect/authorize') {
        return approve()
      }
      if (path === '/slapi/api/openid.connect.token') {
        const sent = new URLSearchParams(body)
        if (
          sent.get('client_id') !== 'slack-client-id' ||
          sent.get('client_secret') !== 'slack-client-secret'
        ) {
          return send(response, 200, { ok: false, error: 'invalid_client' })
        }
        return send(response, 200, { ok: true, access_token: 'xoxp-openid-sample' })
      }
      if (path === '/slapi/api/openid.connect.userInfo') {
        return send(response, 200, {
          ok: true,
          'https://slack.com/user_id': fake.slack.userId,
          'https://slack.com/team_id': fake.slack.teamId,
          'https://slack.com/team_name': fake.slack.teamName,
          'https://slack.com/team_domain': 'sample-team',
          name: fake.slack.name
        })
      }
      if (path === '/slapi/api/chat.postMessage') {
        const sent = JSON.parse(body) as {
          channel: string
          thread_ts?: string
          text: string
          blocks?: unknown
        }
        // BAD-1934: a channel the app is not in, as Slack answers it (200 with its error code).
        if (sent.channel.startsWith('CGONE')) {
          return send(response, 200, { ok: false, error: 'channel_not_found' })
        }
        fake.posted.push({
          source: 'slack',
          where: `${sent.channel}:${sent.thread_ts ?? ''}`,
          text: sent.text,
          auth,
          ...(sent.blocks ? { blocks: sent.blocks } : {})
        })
        return send(response, 200, {
          ok: true,
          ts: `1700000000.${String(fake.posted.length).padStart(6, '0')}`
        })
      }
      send(response, 404, { error: 'not_found', path })
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  const origin = `http://127.0.0.1:${port}`
  fake.origin = origin
  fake.vars = {
    GITHUB_WEB_URL: `${origin}/gh`,
    GITHUB_API_URL: `${origin}/ghapi`,
    LINEAR_WEB_URL: `${origin}/lin`,
    LINEAR_API_URL: `${origin}/linapi`,
    SLACK_WEB_URL: `${origin}/sl`,
    SLACK_API_URL: `${origin}/slapi`,
    GITHUB_APP_ID: '424242',
    // One line: the harness's env file holds no newlines (the Worker reads \n back).
    GITHUB_APP_PRIVATE_KEY: privatePem.trim().replace(/\n/g, '\\n'),
    GITHUB_APP_CLIENT_ID: 'gh-client-id',
    GITHUB_APP_CLIENT_SECRET: 'gh-client-secret',
    LINEAR_CLIENT_ID: 'linear-client-id',
    SLACK_CLIENT_ID: 'slack-client-id',
    SLACK_CLIENT_SECRET: 'slack-client-secret',
    TOKEN_KEY: Buffer.alloc(32, 7).toString('base64url')
  }
  fake.stop = () => new Promise((resolve) => server.close(() => resolve()))
  return fake
}

/** A browser that follows the trip's redirects until it leaves the Worker and the stand-in. */
export async function browse(
  start: string,
  stopAt: (url: URL) => boolean
): Promise<{ url: URL; status: number; text: string }> {
  let url = new URL(start)
  for (let hop = 0; hop < 12; hop++) {
    if (stopAt(url)) {
      return { url, status: 0, text: '' }
    }
    const response = await fetch(url, { redirect: 'manual' })
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      url = new URL(location, url)
      continue
    }
    const text = await response.text()
    const forward = forwardOf(text)
    if (forward) {
      if (stopAt(forward)) {
        return { url: forward, status: 0, text }
      }
      url = forward
      continue
    }
    return { url, status: response.status, text }
  }
  throw new Error('too many redirects')
}

/** BAD-2304: where a page that names the account sends the browser on to by itself; null for none. */
export function forwardOf(text: string): URL | null {
  const to = /<meta http-equiv="refresh" content="\d+;url=([^"]+)">/.exec(text)?.[1]
  return to
    ? new URL(to.replace(/&#(\d+);/g, (_all, code: string) => String.fromCharCode(Number(code))))
    : null
}

/**
 * BAD-1896. The rest the Worker calls: GitHub repositories, comments, reactions and users; Linear
 * users, comments and reactions; Slack users, reactions, history, updates and deletes. True when
 * answered here.
 */
function extraRoutes(
  fake: FakeSources,
  method: string,
  path: string,
  url: URL,
  body: string,
  auth: string,
  response: ServerResponse
): boolean {
  const ok = (value: unknown, status = 200) => {
    send(response, status, value)
    return true
  }
  // GitHub
  const repo = /^\/ghapi\/repositories\/(\d+)$/.exec(path)
  if (repo) {
    return ok({ id: Number(repo[1]), full_name: 'octo-owner/sample-repo' })
  }
  // BAD-1938: a repository by its name, as an installation sees it (find). Only the made-up one exists.
  const named = /^\/ghapi\/repos\/([^/]+)\/([^/]+)$/.exec(path)
  if (named && method === 'GET') {
    if (!auth.startsWith('Bearer ghs_installation_')) {
      return ok({}, 401)
    }
    const full = `${decodeURIComponent(named[1]!)}/${decodeURIComponent(named[2]!)}`.toLowerCase()
    return full === 'octo-owner/sample-repo'
      ? ok({ id: 7700301, full_name: 'octo-owner/sample-repo' })
      : ok({ message: 'Not Found' }, 404)
  }
  const pullPath = /^\/ghapi\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(path)
  if (pullPath) {
    if (!auth.startsWith('Bearer ghs_installation_')) {
      return ok({}, 401)
    }
    const pull = fake.githubPulls[`${pullPath[1]}/${pullPath[2]}#${pullPath[3]}`]
    if (!pull) {
      return ok({ message: 'Not Found' }, 404)
    }
    const mergeable = pull.mergeable.length > 1 ? pull.mergeable.shift() : pull.mergeable[0]
    return ok({
      state: pull.state ?? 'open',
      mergeable,
      html_url: `https://github.com/${pullPath[1]}/${pullPath[2]}/pull/${pullPath[3]}`,
      head: { sha: pull.head },
      base: { sha: pull.base }
    })
  }
  const user = /^\/ghapi\/users\/([^/]+)$/.exec(path)
  if (user) {
    const found = fake.githubUsers[decodeURIComponent(user[1]!).toLowerCase()]
    return found ? ok(found) : ok({ message: 'Not Found' }, 404)
  }
  const list = /^\/ghapi\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(path)
  if (list && method === 'GET') {
    const where = `${list[1]}/${list[2]}#${list[3]}`
    return ok(
      fake.posted
        .map((post, index) => ({ post, id: 5001 + index }))
        .filter(({ post }) => post.source === 'github' && post.where === where)
        .map(({ post, id }) => ({
          id,
          body: post.text,
          created_at: new Date(1_700_000_000_000 + id).toISOString(),
          user: { login: 'sample-app[bot]' }
        }))
    )
  }
  const reaction = /^\/ghapi\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)\/reactions$/.exec(path)
  if (reaction && method === 'POST') {
    if (!auth.startsWith('Bearer ghs_installation_')) {
      return ok({}, 401)
    }
    fake.reactions.push({
      source: 'github',
      where: reaction[1]!,
      name: (JSON.parse(body) as { content: string }).content
    })
    return ok({ id: 1 }, 201)
  }
  const comment = /^\/ghapi\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(path)
  if (comment && method === 'GET') {
    // BAD-1916: the app's own comments (as the POST above numbered them), else one someone else wrote.
    const index = Number(comment[1]) - 5001
    const mine = fake.posted[index]?.source === 'github' ? fake.posted[index] : undefined
    const other = fake.othersGithubComments[comment[1]!]
    const where = mine?.where ?? other?.where
    if (!where) {
      return ok({ message: 'Not Found' }, 404)
    }
    const [repoName, number] = where.split('#')
    const user = mine
      ? { id: 9900999, login: 'sample-app[bot]', type: 'Bot' }
      : { id: 9900303, login: other!.login, type: 'User' }
    return ok({
      id: Number(comment[1]),
      issue_url: `${fake.origin}/ghapi/repos/${repoName}/issues/${number}`,
      user,
      performed_via_github_app: mine ? { id: 424242, slug: 'sample-app' } : null
    })
  }
  if (comment && (method === 'PATCH' || method === 'DELETE')) {
    fake.edited.push({
      source: 'github',
      where: comment[1]!,
      text: method === 'PATCH' ? (JSON.parse(body) as { body: string }).body : null
    })
    if (method === 'DELETE') {
      response.writeHead(204)
      response.end()
      return true
    }
    return ok({ id: Number(comment[1]) })
  }
  // Linear
  if (path === '/linapi/graphql') {
    const sent = JSON.parse(body) as { query: string; variables?: Record<string, unknown> }
    if (sent.query.includes('users(')) {
      const q = String(sent.variables?.q ?? '').toLowerCase()
      return ok({
        data: {
          users: {
            nodes: fake.linearUsers.filter(
              (entry) =>
                entry.name.toLowerCase().includes(q) || entry.displayName.toLowerCase().includes(q)
            ),
            pageInfo: { hasNextPage: false }
          }
        }
      })
    }
    if (sent.query.includes('comment(id')) {
      // BAD-1916: who the posting token is, and who wrote the comment (the app's own posts are comment-N).
      const id = String(sent.variables?.id ?? '')
      const index = Number(/^comment-(\d+)$/.exec(id)?.[1] ?? 0) - 1
      const mine = fake.posted[index]?.source === 'linear' ? fake.posted[index] : undefined
      const other = fake.othersLinearComments[id]
      const viewer = { id: 'linear-app-user-1' }
      if (!mine && !other) {
        return ok({ data: null, errors: [{ message: 'Entity not found: Comment' }] })
      }
      const issue = mine?.where ?? other!.issue
      return ok({
        data: {
          viewer,
          comment: {
            id,
            user: { id: mine ? viewer.id : other!.userId },
            issue: { id: `issue-id-${issue}`, identifier: issue }
          }
        }
      })
    }
    if (sent.query.includes('issue(id')) {
      const issueId = String(sent.variables?.id ?? '')
      const nodes = fake.posted
        .map((post, index) => ({ post, index }))
        .filter(({ post }) => post.source === 'linear' && post.where === issueId)
        .map(({ post, index }) => ({
          id: `comment-${index + 1}`,
          body: post.text,
          createdAt: new Date(1_700_000_000_000 + index).toISOString(),
          user: { name: 'Sample App' }
        }))
      return ok({ data: { issue: { comments: { nodes } } } })
    }
    if (sent.query.includes('agentActivityCreate')) {
      const input = sent.variables?.input as {
        agentSessionId: string
        content: { type: string; body: string }
      }
      fake.activities.push({
        sessionId: input.agentSessionId,
        type: input.content.type,
        body: input.content.body,
        auth
      })
      return ok({
        data: {
          agentActivityCreate: {
            success: true,
            agentActivity: { id: `activity-${fake.activities.length}` }
          }
        }
      })
    }
    if (sent.query.includes('reactionCreate')) {
      const input = sent.variables?.input as { commentId: string; emoji: string }
      fake.reactions.push({ source: 'linear', where: input.commentId, name: input.emoji })
      return ok({ data: { reactionCreate: { success: true } } })
    }
    if (sent.query.includes('commentUpdate') || sent.query.includes('commentDelete')) {
      const update = sent.query.includes('commentUpdate')
      fake.edited.push({
        source: 'linear',
        where: String(sent.variables?.id),
        text: update
          ? ((sent.variables?.input as { body: string } | undefined)?.body ?? null)
          : null
      })
      return ok({
        data: update ? { commentUpdate: { success: true } } : { commentDelete: { success: true } }
      })
    }
    return false
  }
  // Slack
  if (path === '/slapi/api/users.info') {
    const found = fake.slackUsers[url.searchParams.get('user') ?? '']
    return ok(
      found
        ? {
            ok: true,
            user: {
              name: found.name,
              real_name: found.real_name,
              profile: { display_name: found.name }
            }
          }
        : { ok: false, error: 'user_not_found' }
    )
  }
  if (path === '/slapi/api/reactions.add' || path === '/slapi/api/reactions.remove') {
    const sent = JSON.parse(body) as { channel: string; timestamp: string; name: string }
    fake.reactions.push({
      source: 'slack',
      where: `${sent.channel}:${sent.timestamp}`,
      name: sent.name,
      ...(path.endsWith('remove') ? { removed: true as const } : {})
    })
    return ok({ ok: true })
  }
  if (path === '/slapi/api/conversations.replies' || path === '/slapi/api/conversations.history') {
    const sent = JSON.parse(body) as { channel: string; ts?: string }
    const messages = fake.posted
      .map((post, index) => ({ post, ts: `1700000000.${String(index + 1).padStart(6, '0')}` }))
      .filter(
        ({ post }) =>
          post.source === 'slack' &&
          post.where.startsWith(`${sent.channel}:`) &&
          (!sent.ts || post.where === `${sent.channel}:${sent.ts}`)
      )
      .map(({ post, ts }) => ({
        ts,
        text: post.text,
        user: 'UAPPBOT1',
        ...(sent.ts ? { thread_ts: sent.ts } : {})
      }))
    return ok({ ok: true, messages })
  }
  if (path === '/slapi/api/conversations.members') {
    const members = fake.slackChannelMembers[(JSON.parse(body) as { channel: string }).channel]
    return ok(
      members
        ? { ok: true, members, response_metadata: { next_cursor: '' } }
        : { ok: false, error: 'channel_not_found' }
    )
  }
  if (path === '/slapi/api/chat.update' || path === '/slapi/api/chat.delete') {
    const sent = JSON.parse(body) as {
      channel: string
      ts: string
      text?: string
      blocks?: unknown
    }
    fake.edited.push({
      source: 'slack',
      where: `${sent.channel}:${sent.ts}`,
      text: path.endsWith('update') ? (sent.text ?? '') : null
    })
    return ok({ ok: true, ts: sent.ts })
  }
  return false
}
