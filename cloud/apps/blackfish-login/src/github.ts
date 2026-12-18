// GitHub is the identity behind every account: an OAuth App's web flow, then the user's id, login
// and a verified email. GITHUB_WEB_URL and GITHUB_API_URL default to github.com (tests point them
// at a local stand-in).
import { list, type Env } from './env'
import type { GitHubIdentity } from './store'

const USER_AGENT = 'blackfish-login'

function webUrl(env: Env): string {
  return (env.GITHUB_WEB_URL?.trim() || 'https://github.com').replace(/\/+$/, '')
}

function apiUrl(env: Env): string {
  return (env.GITHUB_API_URL?.trim() || 'https://api.github.com').replace(/\/+$/, '')
}

export function githubConfigured(env: Env): boolean {
  return Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim())
}

export function githubAuthorizeUrl(env: Env, issuer: string, state: string): string {
  const url = new URL(`${webUrl(env)}/login/oauth/authorize`)
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID!.trim())
  url.searchParams.set('redirect_uri', `${issuer}/v1/github/callback`)
  url.searchParams.set('scope', 'read:user user:email')
  url.searchParams.set('state', state)
  url.searchParams.set('allow_signup', 'false')
  return url.toString()
}

/** Trades GitHub's code for the user it signed in; throws on any refusal. */
export async function githubIdentity(env: Env, issuer: string, code: string): Promise<GitHubIdentity> {
  const tokenResponse = await fetch(`${webUrl(env)}/login/oauth/access_token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': USER_AGENT },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID?.trim(),
      client_secret: env.GITHUB_CLIENT_SECRET?.trim(),
      code,
      redirect_uri: `${issuer}/v1/github/callback`
    })
  })
  const tokenBody = (await tokenResponse.json().catch(() => ({}))) as { access_token?: unknown }
  if (!tokenResponse.ok || typeof tokenBody.access_token !== 'string') {
    throw new Error('github_token_exchange_failed')
  }
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${tokenBody.access_token}`,
    'user-agent': USER_AGENT,
    'x-github-api-version': '2022-11-28'
  }
  const userResponse = await fetch(`${apiUrl(env)}/user`, { headers })
  const user = (await userResponse.json().catch(() => ({}))) as Record<string, unknown>
  if (!userResponse.ok || typeof user.id !== 'number' || typeof user.login !== 'string') {
    throw new Error('github_user_failed')
  }
  const emailsResponse = await fetch(`${apiUrl(env)}/user/emails`, { headers })
  const emails = emailsResponse.ok ? ((await emailsResponse.json().catch(() => [])) as unknown) : []
  const entries = Array.isArray(emails) ? (emails as Array<Record<string, unknown>>) : []
  const primary = entries.find((entry) => entry.primary === true && entry.verified === true)
  // BAD-1957: an invite by email matches any address GitHub verified, not only the primary one.
  const verifiedEmails = entries.flatMap((entry) =>
    entry.verified === true && typeof entry.email === 'string' ? [entry.email.trim().toLowerCase()] : []
  )
  const email =
    typeof primary?.email === 'string'
      ? primary.email
      : `${user.id}+${user.login}@users.noreply.github.com`
  return {
    id: user.id,
    login: user.login,
    email,
    name: typeof user.name === 'string' && user.name.trim() ? user.name.trim() : null,
    verifiedEmails
  }
}

/** Whether the allow-list names this GitHub user itself (not `*`): an owner, who may invite (BAD-1957). */
export function isOwner(env: Env, user: { id: number; login: string }): boolean {
  return list(env.ALLOWED_GITHUB_USERS).some(
    (entry) => entry === `id:${user.id}` || entry.toLowerCase() === user.login.toLowerCase()
  )
}

/** Whether the allow-list lets this GitHub user in: `*`, their login (any case), or `id:<id>`. */
export function isAllowed(env: Env, user: Pick<GitHubIdentity, 'id' | 'login'>): boolean {
  return list(env.ALLOWED_GITHUB_USERS).some(
    (entry) => entry === '*' || entry === `id:${user.id}` || entry.toLowerCase() === user.login.toLowerCase()
  )
}
