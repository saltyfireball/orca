// BAD-1893. A local stand-in for GitHub, Linear and Slack, as far as the connector Worker calls them:
// each one's OAuth sign-in (which approves at once as the configured person), who signed in, the
// GitHub App's install page and installation tokens, and posting a comment or message. Everything it
// was asked is recorded for the test to read. Made-up people and workspaces only.
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export type Posted = { source: 'github' | 'linear' | 'slack'; where: string; text: string; auth: string }

export type FakeSources = {
  origin: string
  // The Worker's vars that point it here, with the GitHub App's test key and client ids.
  vars: Record<string, string>
  github: { user: { id: number; login: string; name: string }; installations: { id: number; login: string }[] }
  linear: { viewer: { id: string; name: string; displayName: string; email: string; active: boolean; guest: boolean }; organization: { id: string; name: string; urlKey: string } }
  slack: { userId: string; teamId: string; teamName: string; name: string }
  posted: Posted[]
  // Set once the Worker's origin is known: where the install page sends the browser back.
  setWorkerOrigin: (origin: string) => void
  // The install page installs the app on this account (GitHub's own choice in the real page).
  installOn: { id: number; login: string }
  stop: () => Promise<void>
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')))
    request.on('end', () => resolve(text))
  })
}

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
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
  if (!header || !payload || !signature) return null
  const ok = verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), createPublicKey(publicPem), Buffer.from(signature, 'base64url'))
  return ok ? (JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>) : null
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
      viewer: { id: 'linear-user-1', name: 'Sam Sample', displayName: 'sam', email: 'sam@example.test', active: true, guest: false },
      organization: { id: 'org-fixture-1', name: 'Sample Org', urlKey: 'sample' }
    },
    slack: { userId: 'UFIXTURE1', teamId: 'TFIXTURE1', teamName: 'Sample Team', name: 'Sam' },
    posted: [],
    setWorkerOrigin: (origin) => (workerOrigin = origin),
    installOn: { id: 4242001, login: 'octo-owner' }
  }
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://fake')
      const path = url.pathname
      const body = request.method === 'POST' ? await readBody(request) : ''
      const auth = request.headers.authorization ?? ''
      const approve = () => {
        const code = `code-${Math.random().toString(36).slice(2)}`
        const challenge = url.searchParams.get('code_challenge')
        if (challenge) challenges.set(code, challenge)
        const back = new URL(url.searchParams.get('redirect_uri') ?? '')
        back.searchParams.set('code', code)
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        redirect(response, back.toString())
      }
      // GitHub
      if (path === '/gh/login/oauth/authorize') return approve()
      if (path === '/gh/login/oauth/access_token') {
        const sent = JSON.parse(body) as { client_id: string; client_secret: string; code: string }
        if (sent.client_id !== 'gh-client-id' || sent.client_secret !== 'gh-client-secret') return send(response, 401, { error: 'bad_client' })
        return send(response, 200, { access_token: `ghu_${sent.code}` })
      }
      if (path.startsWith('/gh/apps/') && path.endsWith('/installations/new')) {
        if (!fake.github.installations.some((row) => row.id === fake.installOn.id)) fake.github.installations.push(fake.installOn)
        const back = new URL(`${workerOrigin}/connect/github/setup`)
        back.searchParams.set('installation_id', String(fake.installOn.id))
        back.searchParams.set('setup_action', 'install')
        back.searchParams.set('state', url.searchParams.get('state') ?? '')
        return redirect(response, back.toString())
      }
      if (path === '/ghapi/user') return auth.startsWith('Bearer ghu_') ? send(response, 200, fake.github.user) : send(response, 401, {})
      if (path === '/ghapi/user/installations') {
        return auth.startsWith('Bearer ghu_')
          ? send(response, 200, { installations: fake.github.installations.map((row) => ({ id: row.id, account: { login: row.login } })) })
          : send(response, 401, {})
      }
      const tokenFor = /^\/ghapi\/app\/installations\/(\d+)\/access_tokens$/.exec(path)
      if (tokenFor && request.method === 'POST') {
        const claims = verifyAppJwt(auth.replace(/^Bearer /, ''), publicPem)
        if (!claims || claims.iss !== '424242') return send(response, 401, { message: 'bad app jwt' })
        return send(response, 201, { token: `ghs_installation_${tokenFor[1]}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
      }
      const comment = /^\/ghapi\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/comments$/.exec(path)
      if (comment && request.method === 'POST') {
        if (!auth.startsWith('Bearer ghs_installation_')) return send(response, 401, {})
        fake.posted.push({ source: 'github', where: `${comment[1]}/${comment[2]}#${comment[3]}`, text: (JSON.parse(body) as { body: string }).body, auth })
        return send(response, 201, { id: 5000 + fake.posted.length })
      }
      // Linear
      if (path === '/lin/oauth/authorize') return approve()
      if (path === '/linapi/oauth/token') {
        const sent = new URLSearchParams(body)
        const challenge = challenges.get(sent.get('code') ?? '')
        const verifier = sent.get('code_verifier') ?? ''
        if (!challenge || createHash('sha256').update(verifier).digest('base64url') !== challenge || sent.get('client_id') !== 'linear-client-id') {
          return send(response, 400, { error: 'invalid_grant' })
        }
        return send(response, 200, { access_token: `lin_oauth_${sent.get('code')}`, refresh_token: 'lin_refresh_sample', expires_in: 86_400 })
      }
      if (path === '/linapi/graphql') {
        const sent = JSON.parse(body) as { query: string; variables?: { input?: { issueId: string; body: string } } }
        if (sent.query.includes('viewer')) {
          if (!auth.startsWith('Bearer lin_oauth_')) return send(response, 401, {})
          return send(response, 200, { data: { viewer: { ...fake.linear.viewer, organization: fake.linear.organization } } })
        }
        if (sent.query.includes('commentCreate')) {
          fake.posted.push({ source: 'linear', where: sent.variables?.input?.issueId ?? '', text: sent.variables?.input?.body ?? '', auth })
          return send(response, 200, { data: { commentCreate: { success: true, comment: { id: `comment-${fake.posted.length}` } } } })
        }
      }
      // Slack
      if (path === '/sl/openid/connect/authorize') return approve()
      if (path === '/slapi/api/openid.connect.token') {
        const sent = new URLSearchParams(body)
        if (sent.get('client_id') !== 'slack-client-id' || sent.get('client_secret') !== 'slack-client-secret') return send(response, 200, { ok: false, error: 'invalid_client' })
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
        const sent = JSON.parse(body) as { channel: string; thread_ts: string; text: string }
        fake.posted.push({ source: 'slack', where: `${sent.channel}:${sent.thread_ts}`, text: sent.text, auth })
        return send(response, 200, { ok: true, ts: `1700000000.${String(fake.posted.length).padStart(6, '0')}` })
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
export async function browse(start: string, stopAt: (url: URL) => boolean): Promise<{ url: URL; status: number; text: string }> {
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
    return { url, status: response.status, text: await response.text() }
  }
  throw new Error('too many redirects')
}
