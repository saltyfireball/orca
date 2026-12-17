// BAD-1893. The sign-in each connect trip goes through: GitHub (the GitHub App's user
// authorization), Linear (OAuth with PKCE, so the login the desktop keeps refreshes with the client
// id alone) and Slack (Sign in with Slack, OpenID Connect). Each proves who the person is there.
import { z } from 'zod'
import { sourceUrl, type Env } from './env'

export type ConnectSource = 'github' | 'linear' | 'slack'

export type Proved = {
  identity: { userId: string; name: string; handle: string; email?: string }
  workspace?: { id: string; name: string; urlKey: string }
  // Linear: a guest or inactive user, who may not use the workspace's bots.
  notMember?: boolean
  // Linear: the person's own login, for the desktop that sent a loginKey.
  login?: { accessToken: string; refreshToken: string; expiresAt: number; clientId: string }
  // GitHub: the app's installations this person can see (with the repositories of each they see,
  // BAD-1917), and their token for a later look.
  installations?: { id: string; login: string; repos: string[] }[]
  // Linear: the teams this person sees (BAD-1917).
  teams?: string[]
  userToken?: string
}

export class ProviderError extends Error {}

const TIMEOUT_MS = 15_000
const USER_AGENT = 'blackfish-connector'

async function call<T extends z.ZodType>(url: string, init: RequestInit, schema: T): Promise<z.infer<T>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!response.ok) {
    throw new ProviderError(`${new URL(url).pathname} answered ${response.status}`)
  }
  const parsed = schema.safeParse(await response.json())
  if (!parsed.success) {
    throw new ProviderError(`${new URL(url).pathname} answered an unexpected body`)
  }
  return parsed.data
}

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString()

export function configured(env: Env, source: ConnectSource): boolean {
  if (!env.TOKEN_KEY) {
    return false
  }
  switch (source) {
    case 'github':
      return Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET)
    case 'linear':
      return Boolean(env.LINEAR_CLIENT_ID)
    case 'slack':
      return Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET)
  }
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  let text = ''
  for (const byte of digest) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Where the browser goes to sign in. */
export function authorizeUrl(
  env: Env,
  source: ConnectSource,
  trip: { state: string; redirectUri: string; switchAccount: boolean; challenge: string }
): string {
  if (source === 'github') {
    const url = new URL(`${sourceUrl(env, 'githubWeb')}/login/oauth/authorize`)
    url.search = form({ client_id: env.GITHUB_APP_CLIENT_ID!, redirect_uri: trip.redirectUri, state: trip.state })
    if (trip.switchAccount) url.searchParams.set('prompt', 'select_account')
    return url.toString()
  }
  if (source === 'linear') {
    const url = new URL(`${sourceUrl(env, 'linearWeb')}/oauth/authorize`)
    url.search = form({
      client_id: env.LINEAR_CLIENT_ID!,
      redirect_uri: trip.redirectUri,
      response_type: 'code',
      scope: 'read,write',
      state: trip.state,
      code_challenge: trip.challenge,
      code_challenge_method: 'S256',
      // Lets the person pick the workspace (and so the account) every time.
      prompt: 'consent'
    })
    return url.toString()
  }
  const url = new URL(`${sourceUrl(env, 'slackWeb')}/openid/connect/authorize`)
  url.search = form({
    response_type: 'code',
    scope: 'openid profile email',
    client_id: env.SLACK_CLIENT_ID!,
    state: trip.state,
    nonce: trip.state,
    redirect_uri: trip.redirectUri
  })
  return url.toString()
}

const GitHubToken = z.object({ access_token: z.string().min(1) })
const GitHubUser = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullish(),
  email: z.string().nullish()
})
const GitHubInstallations = z.object({
  installations: z.array(z.object({ id: z.number().int().positive(), account: z.object({ login: z.string() }).nullish() }))
})

const GitHubRepos = z.object({ total_count: z.number().int().nonnegative(), repositories: z.array(z.object({ id: z.number().int().positive() })) })
// Pages of 100 read per installation; a person who sees more is shown the first 2,000 (BAD-1917).
const REPO_PAGES = 20

/** BAD-1917. The repositories of one installation a user token can see, by id. */
async function gitHubReposOf(env: Env, userToken: string, installationId: string): Promise<string[]> {
  const repos: string[] = []
  for (let page = 1; page <= REPO_PAGES; page++) {
    const listed = await call(
      `${sourceUrl(env, 'githubApi')}/user/installations/${encodeURIComponent(installationId)}/repositories?per_page=100&page=${page}`,
      { headers: { authorization: `Bearer ${userToken}`, accept: 'application/vnd.github+json', 'user-agent': USER_AGENT } },
      GitHubRepos
    )
    repos.push(...listed.repositories.map((repo) => String(repo.id)))
    if (listed.repositories.length < 100 || repos.length >= listed.total_count) break
  }
  return repos
}

/** The GitHub App's installations a user token can see, each with the repositories it sees there. */
export async function gitHubInstallationsOf(env: Env, userToken: string): Promise<{ id: string; login: string; repos: string[] }[]> {
  const listed = await call(
    `${sourceUrl(env, 'githubApi')}/user/installations?per_page=100`,
    { headers: { authorization: `Bearer ${userToken}`, accept: 'application/vnd.github+json', 'user-agent': USER_AGENT } },
    GitHubInstallations
  )
  const out: { id: string; login: string; repos: string[] }[] = []
  for (const row of listed.installations) {
    const id = String(row.id)
    out.push({ id, login: row.account?.login ?? '', repos: await gitHubReposOf(env, userToken, id) })
  }
  return out
}

const LinearToken = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive()
})
const LinearViewer = z.object({
  data: z.object({
    viewer: z.object({
      id: z.string().min(1),
      name: z.string(),
      displayName: z.string(),
      email: z.string().nullish(),
      active: z.boolean(),
      guest: z.boolean().nullish(),
      organization: z.object({ id: z.string().min(1), name: z.string(), urlKey: z.string() })
    }),
    // BAD-1917: the teams the person sees (public ones and the private ones they are in).
    teams: z.object({ nodes: z.array(z.object({ id: z.string().min(1) })) }).optional()
  })
})

const SlackToken = z.object({ ok: z.literal(true), access_token: z.string().min(1) })
const SlackUser = z.object({
  ok: z.literal(true),
  'https://slack.com/user_id': z.string().min(1),
  'https://slack.com/team_id': z.string().min(1),
  'https://slack.com/team_name': z.string().optional(),
  'https://slack.com/team_domain': z.string().optional(),
  name: z.string().optional(),
  email: z.string().optional()
})

/** Spends the provider's code and proves who signed in. */
export async function finish(
  env: Env,
  source: ConnectSource,
  trip: { code: string; redirectUri: string; verifier: string }
): Promise<Proved> {
  if (source === 'github') {
    const { access_token: userToken } = await call(
      `${sourceUrl(env, 'githubWeb')}/login/oauth/access_token`,
      {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': USER_AGENT },
        body: JSON.stringify({
          client_id: env.GITHUB_APP_CLIENT_ID,
          client_secret: env.GITHUB_APP_CLIENT_SECRET,
          code: trip.code,
          redirect_uri: trip.redirectUri
        })
      },
      GitHubToken
    )
    const user = await call(
      `${sourceUrl(env, 'githubApi')}/user`,
      { headers: { authorization: `Bearer ${userToken}`, accept: 'application/vnd.github+json', 'user-agent': USER_AGENT } },
      GitHubUser
    )
    return {
      identity: {
        userId: String(user.id),
        name: user.name || user.login,
        handle: user.login,
        ...(user.email ? { email: user.email } : {})
      },
      installations: await gitHubInstallationsOf(env, userToken),
      userToken
    }
  }
  if (source === 'linear') {
    const token = await call(
      `${sourceUrl(env, 'linearApi')}/oauth/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form({
          grant_type: 'authorization_code',
          code: trip.code,
          redirect_uri: trip.redirectUri,
          client_id: env.LINEAR_CLIENT_ID!,
          code_verifier: trip.verifier
        })
      },
      LinearToken
    )
    const { viewer, teams } = (
      await call(
        `${sourceUrl(env, 'linearApi')}/graphql`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            query: '{ viewer { id name displayName email active guest organization { id name urlKey } } teams(first: 250) { nodes { id } } }'
          })
        },
        LinearViewer
      )
    ).data
    return {
      identity: {
        userId: viewer.id,
        name: viewer.name,
        handle: viewer.displayName,
        ...(viewer.email ? { email: viewer.email } : {})
      },
      workspace: { id: viewer.organization.id, name: viewer.organization.name, urlKey: viewer.organization.urlKey },
      notMember: !viewer.active || viewer.guest === true,
      teams: (teams?.nodes ?? []).map((team) => team.id),
      login: {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: Date.now() + token.expires_in * 1000,
        clientId: env.LINEAR_CLIENT_ID!
      }
    }
  }
  const token = await call(
    `${sourceUrl(env, 'slackApi')}/api/openid.connect.token`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({
        client_id: env.SLACK_CLIENT_ID!,
        client_secret: env.SLACK_CLIENT_SECRET!,
        code: trip.code,
        redirect_uri: trip.redirectUri
      })
    },
    SlackToken
  )
  const user = await call(
    `${sourceUrl(env, 'slackApi')}/api/openid.connect.userInfo`,
    { headers: { authorization: `Bearer ${token.access_token}` } },
    SlackUser
  )
  const name = user.name ?? user['https://slack.com/user_id']
  return {
    identity: {
      userId: user['https://slack.com/user_id'],
      name,
      handle: name,
      ...(user.email ? { email: user.email } : {})
    },
    workspace: {
      id: user['https://slack.com/team_id'],
      name: user['https://slack.com/team_name'] ?? '',
      urlKey: user['https://slack.com/team_domain'] ?? ''
    }
  }
}
