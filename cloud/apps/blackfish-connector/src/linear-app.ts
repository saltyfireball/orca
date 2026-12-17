// BAD-1927. The Linear OAuth app installed as an app user (actor=app) in a linked organization, so
// replies, a bot's own comments and the shared verbs post as the app rather than as a person.
//   POST /admin/linear/app-install { workspaceId }  -> { authorizeUrl, expiresAt }
// mints one single-use link for the operator to open; Linear sends the browser back to the Linear
// app's one redirect URI, /connect/linear/callback, where the state tells it from a connect trip. The
// code is spent (PKCE, plus the client secret when LINEAR_CLIENT_SECRET is set), the organization
// the token is for must be the one the link was made for, and the token with its refresh token
// becomes that organization's posting token (post_tokens, sealed with TOKEN_KEY).
import { z } from 'zod'
import { boxOpen, boxSeal, randomCode } from './crypto'
import { installation } from './directory'
import { sourceUrl, type Env } from './env'
import { PostUnavailable } from './posting'
import { pkceChallenge, ProviderError } from './providers'
import { ensureSchema } from './schema'

// Long enough for the operator to hand the link to the person who installs it.
export const APP_INSTALL_MS = 7 * 24 * 60 * 60_000
// What the connector does with the token: read issues, comments and members; comment, edit, delete
// and react (the shared verbs). app:mentionable lets people mention the app user: without it Linear
// refuses a comment that mentions it ("App user not valid") and its editor does not offer it.
export const APP_SCOPES = 'read,write,app:mentionable'
const TIMEOUT_MS = 15_000
// Refreshed this long before it expires.
const REFRESH_EARLY_MS = 5 * 60_000

export type AppPage = { title: string; text: string; status?: number }

const TokenAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional()
})
const AppViewer = z.object({
  data: z.object({
    viewer: z.object({ id: z.string().min(1), name: z.string() }),
    organization: z.object({ id: z.string().min(1), name: z.string() })
  })
})

// A refreshable posting token as stored (sealed). A token the operator pasted is stored as is.
type Refreshable = { accessToken: string; refreshToken: string; expiresAt: number }

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString()

// The OAuth error code a refusal names (RFC 6749 5.2: invalid_client, invalid_grant, ...), so a failed
// exchange says why. Only a short code is kept: the description may echo what was sent.
export function oauthErrorCode(body: string): string {
  try {
    const code = (JSON.parse(body) as { error?: unknown }).error
    return typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? ` ${code}` : ''
  } catch {
    return ''
  }
}

async function tokenCall(env: Env, fields: Record<string, string>): Promise<z.infer<typeof TokenAnswer>> {
  const response = await fetch(`${sourceUrl(env, 'linearApi')}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ ...fields, client_id: env.LINEAR_CLIENT_ID!, ...(env.LINEAR_CLIENT_SECRET ? { client_secret: env.LINEAR_CLIENT_SECRET } : {}) }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!response.ok) {
    throw new ProviderError(`/oauth/token answered ${response.status}${oauthErrorCode(await response.text())}`)
  }
  const parsed = TokenAnswer.safeParse(await response.json())
  if (!parsed.success) {
    throw new ProviderError('/oauth/token answered an unexpected body')
  }
  return parsed.data
}

/** What post_tokens keeps for a token Linear answered: refreshable when Linear gave a refresh token. */
export function storedToken(answer: z.infer<typeof TokenAnswer>, now = Date.now()): string {
  if (!answer.refresh_token || !answer.expires_in) {
    return answer.access_token
  }
  return JSON.stringify({ accessToken: answer.access_token, refreshToken: answer.refresh_token, expiresAt: now + answer.expires_in * 1000 } satisfies Refreshable)
}

function readRefreshable(stored: string): Refreshable | null {
  if (!stored.startsWith('{')) {
    return null
  }
  try {
    const value = JSON.parse(stored) as Partial<Refreshable>
    return typeof value.accessToken === 'string' && typeof value.refreshToken === 'string' && typeof value.expiresAt === 'number' ? (value as Refreshable) : null
  } catch {
    return null
  }
}

/**
 * The bearer token to post with in a Linear organization, from what post_tokens holds: a pasted token
 * as is, an installed app's token refreshed (and stored again) when it is about to expire.
 */
export async function linearBearer(env: Env, organizationId: string, stored: string): Promise<string> {
  const held = readRefreshable(stored)
  if (!held) {
    return stored
  }
  if (held.expiresAt - REFRESH_EARLY_MS > Date.now()) {
    return held.accessToken
  }
  if (!env.LINEAR_CLIENT_ID || !env.TOKEN_KEY) {
    throw new PostUnavailable('the Linear app token expired and LINEAR_CLIENT_ID is not set')
  }
  let answer: z.infer<typeof TokenAnswer>
  try {
    answer = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: held.refreshToken })
  } catch (error) {
    throw new PostUnavailable(`the Linear app token could not be refreshed (${error instanceof Error ? error.message : 'unknown'})`)
  }
  const next = storedToken({ ...answer, refresh_token: answer.refresh_token ?? held.refreshToken })
  await env.DB.prepare('UPDATE post_tokens SET token = ? WHERE source = ? AND workspace_id = ?')
    .bind(await boxSeal(env.TOKEN_KEY, next), 'linear', organizationId)
    .run()
  return answer.access_token
}

/** POST /admin/linear/app-install: one link that installs the app in a linked organization. */
export async function startAppInstall(env: Env, request: Request, workspaceId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!env.LINEAR_CLIENT_ID || !env.TOKEN_KEY) {
    return { status: 503, body: { error: 'not_configured' } }
  }
  const row = await installation(env.DB, 'linear', workspaceId)
  if (!row?.accountId) {
    return { status: 404, body: { error: 'unknown_installation' } }
  }
  await ensureSchema(env.DB)
  const state = randomCode()
  const verifier = randomCode()
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM linear_app_installs WHERE created_at < ?').bind(now - APP_INSTALL_MS),
    env.DB.prepare('INSERT INTO linear_app_installs (state, workspace_id, verifier, created_at) VALUES (?, ?, ?, ?)').bind(state, workspaceId, await boxSeal(env.TOKEN_KEY, verifier), now)
  ])
  const url = new URL(`${sourceUrl(env, 'linearWeb')}/oauth/authorize`)
  url.search = form({
    client_id: env.LINEAR_CLIENT_ID,
    redirect_uri: appRedirectUri(request.url),
    response_type: 'code',
    scope: APP_SCOPES,
    actor: 'app',
    state,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
    prompt: 'consent'
  })
  return { status: 200, body: { authorizeUrl: url.toString(), expiresAt: new Date(now + APP_INSTALL_MS).toISOString() } }
}

/** The Linear app's redirect URI: the connect trips' callback, which tells an install by its state. */
export const appRedirectUri = (from: string): string => `${new URL(from).origin}/connect/linear/callback`

/**
 * The browser's return to /connect/linear/callback when its state is an install link's; null when it
 * is not (a connect trip's), so the trip handles it.
 */
export async function appInstallCallback(env: Env, url: URL): Promise<AppPage | null> {
  const state = url.searchParams.get('state') ?? ''
  if (!state || !env.TOKEN_KEY) {
    return null
  }
  await ensureSchema(env.DB)
  const row = await env.DB.prepare('SELECT workspace_id, verifier, created_at, used FROM linear_app_installs WHERE state = ?')
    .bind(state)
    .first<{ workspace_id: string; verifier: string; created_at: number; used: number }>()
  if (!row) {
    return null
  }
  if (row.used === 1 || Date.now() - row.created_at > APP_INSTALL_MS) {
    return { title: 'This install link has expired', text: 'Ask for a new install link and open it once.', status: 410 }
  }
  const code = url.searchParams.get('code')
  if (!code) {
    return { title: 'Install cancelled', text: 'Linear did not install the app. The same link still works until it expires.' }
  }
  // Spent once, before the code is.
  const spent = await env.DB.prepare('UPDATE linear_app_installs SET used = 1 WHERE state = ? AND used = 0').bind(state).run()
  if ((spent.meta.changes ?? 0) === 0) {
    return { title: 'This install link has expired', text: 'Ask for a new install link and open it once.', status: 410 }
  }
  const verifier = await boxOpen(env.TOKEN_KEY, row.verifier)
  let answer: z.infer<typeof TokenAnswer>
  let viewer: z.infer<typeof AppViewer>['data']
  try {
    answer = await tokenCall(env, { grant_type: 'authorization_code', code, redirect_uri: appRedirectUri(url.href), code_verifier: verifier ?? '' })
    const response = await fetch(`${sourceUrl(env, 'linearApi')}/graphql`, {
      method: 'POST',
      headers: { authorization: `Bearer ${answer.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ viewer { id name } organization { id name } }' }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (!response.ok) {
      throw new ProviderError(`/graphql answered ${response.status}`)
    }
    const parsed = AppViewer.safeParse(await response.json())
    if (!parsed.success) {
      throw new ProviderError('/graphql answered an unexpected body')
    }
    viewer = parsed.data.data
  } catch (error) {
    const reason = error instanceof ProviderError ? error.message : 'Linear could not be reached'
    console.error('[blackfish-connector] linear app install failed', reason, env.LINEAR_CLIENT_SECRET ? 'with client secret' : 'without client secret')
    return {
      title: 'Install failed',
      text: `Linear did not hand over the app token (${reason}${env.LINEAR_CLIENT_SECRET ? '' : '; LINEAR_CLIENT_SECRET is not set'}). Ask for a new install link and try again.`,
      status: 502
    }
  }
  if (viewer.organization.id !== row.workspace_id) {
    return {
      title: 'Installed in another workspace',
      text: `The app was installed in ${viewer.organization.name}, not the workspace this link was for, so nothing was kept. Ask for a new link and pick the right workspace on Linear's page.`,
      status: 409
    }
  }
  await env.DB.prepare('INSERT INTO post_tokens (source, workspace_id, token) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET token = excluded.token')
    .bind('linear', row.workspace_id, await boxSeal(env.TOKEN_KEY, storedToken(answer)))
    .run()
  return {
    title: `Installed in ${viewer.organization.name}`,
    text: `Bot replies in this workspace now post as ${viewer.viewer.name}. You can close this page.`
  }
}
