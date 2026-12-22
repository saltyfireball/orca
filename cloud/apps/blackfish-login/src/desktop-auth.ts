// The desktop sign-in endpoints profile-cloud-auth-config.ts names, answering in the shapes
// profile-cloud-client.ts reads: authorize (browser, PKCE), session, refresh, capabilities,
// profile, org, logout, and the client probe.
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { pkceMatches, randomToken, sha256, timingSafeEqual } from './crypto'
import { isDesktopClient } from './env'
import { githubAuthorizeUrl, githubConfigured, isOwner } from './github'
import { fail, HttpError, json, readJsonBody, redirect } from './http'
import { errorPage } from './pages'
import { limitAccount } from './rate-limit'
import {
  machineOwner,
  createProfile,
  createSession,
  defaultProfile,
  getAccount,
  revokeSession,
  rotateRefreshToken,
  sessionForRefreshToken,
  getProfile,
  type Account,
  type Profile,
  type Session
} from './store'
import { mintAccessToken, mintWakeToken, type Subject } from './tokens'

export const AUTH_REQUEST_TTL_MS = 10 * 60_000
export const AUTH_CODE_TTL_MS = 5 * 60_000
export const MACHINE_ID = /^[A-Za-z0-9_-]{16,64}$/

/** Only the desktop's own loopback listener may receive a code. */
export function isLoopbackRedirect(value: string | null): value is string {
  if (!value) {
    return false
  }
  try {
    const url = new URL(value)
    return (
      url.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.port !== '' &&
      !url.username &&
      !url.password &&
      !url.hash
    )
  } catch {
    return false
  }
}

/** The page that shows a code to paste into a server's sign-in (orca-server-sign-in-run.ts). */
export function hostedCodePageUri(ctx: Ctx): string {
  return `${ctx.issuer}/v1/desktop/auth/server-sign-in/code`
}

function withParams(base: string, params: Record<string, string>): string {
  const url = new URL(base)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

export async function authorize(ctx: Ctx): Promise<Response> {
  const params = new URL(ctx.request.url).searchParams
  const clientId = params.get('client_id')
  const redirectUri = params.get('redirect_uri')
  // Never redirect to an address we have not checked: a bad client or redirect is a page.
  if (!isDesktopClient(ctx.env, clientId)) {
    return errorPage('This sign-in link names an app Blackfish Cloud does not know.')
  }
  if (!isLoopbackRedirect(redirectUri) && redirectUri !== hostedCodePageUri(ctx)) {
    return errorPage('This sign-in link does not return to the app on this computer.')
  }
  const state = params.get('state') ?? ''
  const back = (error: string) => redirect(withParams(redirectUri, { error, state }))
  const challenge = params.get('code_challenge') ?? ''
  const nonce = params.get('nonce') ?? ''
  if (
    params.get('response_type') !== 'code' ||
    params.get('code_challenge_method') !== 'S256' ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
    !state ||
    state.length > 512 ||
    !nonce ||
    nonce.length > 512
  ) {
    return back('invalid_request')
  }
  if (!githubConfigured(ctx.env)) {
    return back('temporarily_unavailable')
  }
  const id = randomToken(32)
  const localProfileId = params.get('local_profile_id')?.slice(0, 128) ?? null
  await ctx.env.DB.prepare(
    `INSERT INTO auth_requests (id, client_id, redirect_uri, code_challenge, nonce, state, local_profile_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(id, clientId, redirectUri, challenge, nonce, state, localProfileId, ctx.now, ctx.now + AUTH_REQUEST_TTL_MS)
    .run()
  return redirect(githubAuthorizeUrl(ctx.env, ctx.issuer, id))
}

export type CodeGrant = {
  accountId: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  nonce: string
  state: string
  localProfileId: string | null
}

/** A one-use code for `grant`, redeemed at the session endpoint with the PKCE verifier. */
export async function issueAuthCode(ctx: Ctx, grant: CodeGrant): Promise<string> {
  const code = `bfc_${randomToken(32)}`
  await ctx.env.DB.prepare(
    `INSERT INTO auth_codes (code_hash, account_id, client_id, redirect_uri, code_challenge, nonce, state, local_profile_id, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      await sha256(code),
      grant.accountId,
      grant.clientId,
      grant.redirectUri,
      grant.codeChallenge,
      grant.nonce,
      grant.state,
      grant.localProfileId,
      ctx.now + AUTH_CODE_TTL_MS
    )
    .run()
  return code
}

function cloudSummary(account: Account, profile: Profile) {
  return {
    cloudProfileId: profile.id,
    userId: account.id,
    email: account.email,
    displayName: account.display_name ?? account.github_login,
    linkedAt: profile.created_at
  }
}

/**
 * What every signed-in account may use (BAD-1930). The desktop reads Orca Relay as included only
 * when `relay.use` is true (relay-auth-context.ts); Blackfish Relay is our own service, so every
 * account that signs in gets it. `bots.teamSharing` (BAD-1957) offers Share with teammates: the
 * connector Worker serves shares, and only admitted accounts (owners and the invited) sign in.
 * `connector.hostKey` (BAD-1961) has the desktop sign its connector-token requests with the install's
 * key from the first try. No teams yet, so no team flags (`team_settings` and the rest) and no
 * organizations.
 */
export const ACCOUNT_FLAGS = Object.freeze({ 'relay.use': true, 'bots.teamSharing': true, 'connector.hostKey': true })

function capabilities(now: number) {
  // refreshedAt marks the answer as the server's.
  return { flags: { ...ACCOUNT_FLAGS }, refreshedAt: now }
}

function subjectOf(account: Account, profile: Profile): Subject {
  return { accountId: account.id, profileId: profile.id, githubId: account.github_id }
}

/**
 * The wake token the session and refresh answers carry for an install no other account holds. It
 * claims nothing (BAD-1961): only a connector-token request signed with the install's key does.
 */
async function wakeTokenFor(ctx: Ctx, account: Account, profile: Profile, machineId: unknown) {
  if (typeof machineId !== 'string' || !MACHINE_ID.test(machineId)) {
    return undefined
  }
  const owner = await machineOwner(ctx.env.DB, machineId)
  if (owner !== null && owner !== account.id) {
    return undefined
  }
  const wake = await mintWakeToken(ctx.env, ctx.issuer, subjectOf(account, profile), machineId, ctx.now)
  return { token: wake.token, expiresAt: wake.expiresAt }
}

/**
 * BAD-2048: an owner's sign-in names its install (machineId). An id no account holds yet is bound to that
 * owner at once, with no key: the install's first proven claim (store.ts claimMachine) adopts its key, and
 * an invited account that claims the id before then is refused (host_owned_elsewhere). Only an owner's
 * sign-in binds, and only an unclaimed id; a refresh binds nothing (BAD-1961).
 */
async function ownerSignInBindsMachine(ctx: Ctx, account: Account, machineId: unknown): Promise<void> {
  if (typeof machineId !== 'string' || !MACHINE_ID.test(machineId)) {
    return
  }
  if (!isOwner(ctx.env, { id: account.github_id, login: account.github_login })) {
    return
  }
  await ctx.env.DB.prepare(
    `INSERT INTO hosts (kind, host_id, account_id, public_key, first_seen_at, last_seen_at) VALUES ('machine', ?1, ?2, NULL, ?3, ?3)
     ON CONFLICT (kind, host_id) DO NOTHING`
  )
    .bind(machineId, account.id, ctx.now)
    .run()
}

async function sessionAnswer(
  ctx: Ctx,
  account: Account,
  profile: Profile,
  session: Session,
  refreshToken: string,
  machineId?: unknown
): Promise<Response> {
  const access = await mintAccessToken(ctx.env, ctx.issuer, subjectOf(account, profile), session.id, ctx.now)
  const wakeToken = await wakeTokenFor(ctx, account, profile, machineId)
  return json({
    accessToken: access.token,
    refreshToken,
    expiresAt: access.expiresAt,
    cloud: cloudSummary(account, profile),
    organizations: [],
    capabilities: capabilities(ctx.now),
    ...(wakeToken ? { wakeToken } : {})
  })
}

const SessionBody = z.object({
  code: z.string().min(1).max(256),
  codeVerifier: z.string().min(43).max(128),
  nonce: z.string().min(1).max(512),
  redirectUri: z.string().min(1).max(2048),
  state: z.string().min(1).max(512),
  localProfileId: z.string().max(128).optional(),
  machineId: z.string().max(64).optional()
})

type CodeRow = CodeGrant & { account_id: string }

export async function session(ctx: Ctx): Promise<Response> {
  const parsed = SessionBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const body = parsed.data
  const hash = await sha256(body.code)
  // Counted before the code is spent, so a 429 leaves it for the retry.
  const owner = await ctx.env.DB.prepare('SELECT account_id FROM auth_codes WHERE code_hash = ?')
    .bind(hash)
    .first<{ account_id: string }>()
  if (owner) {
    await limitAccount(ctx.env, owner.account_id)
  }
  // Spend the code first, so two redemptions can never both pass.
  const spent = await ctx.env.DB.prepare(
    'UPDATE auth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?'
  )
    .bind(ctx.now, hash, ctx.now)
    .run()
  if (spent.meta.changes !== 1) {
    return fail(400, 'invalid_grant')
  }
  const row = await ctx.env.DB.prepare(
    `SELECT account_id, client_id AS clientId, redirect_uri AS redirectUri, code_challenge AS codeChallenge,
            nonce, state FROM auth_codes WHERE code_hash = ?`
  )
    .bind(hash)
    .first<CodeRow>()
  if (
    !row ||
    !timingSafeEqual(row.redirectUri, body.redirectUri) ||
    !timingSafeEqual(row.nonce, body.nonce) ||
    !timingSafeEqual(row.state, body.state) ||
    !(await pkceMatches(body.codeVerifier, row.codeChallenge))
  ) {
    return fail(400, 'invalid_grant')
  }
  const account = await getAccount(ctx.env.DB, row.account_id)
  if (!account) {
    return fail(400, 'invalid_grant')
  }
  const profile = await defaultProfile(ctx.env.DB, account.id, ctx.now)
  const created = await createSession(ctx.env.DB, account.id, profile.id, row.clientId, ctx.now)
  // BAD-2048: an owner's new install id is theirs from the sign-in on.
  await ownerSignInBindsMachine(ctx, account, body.machineId)
  return sessionAnswer(ctx, account, profile, created.session, created.refreshToken, body.machineId)
}

const RefreshBody = z.object({ refreshToken: z.string().min(1).max(256), machineId: z.string().max(64).optional() })

export async function refresh(ctx: Ctx): Promise<Response> {
  const parsed = RefreshBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  // Counted before the token rotates, so a 429 leaves it for the retry (never 401: that signs out).
  const current = await sessionForRefreshToken(ctx.env.DB, parsed.data.refreshToken, ctx.now)
  if (current) {
    await limitAccount(ctx.env, current.account_id)
  }
  const rotated = await rotateRefreshToken(ctx.env.DB, parsed.data.refreshToken, ctx.now)
  if (rotated.status !== 'rotated') {
    // The only answer that makes the desktop drop its sign-in (profile-cloud-session-refresh.ts).
    return fail(401, 'invalid_refresh_token')
  }
  const account = await getAccount(ctx.env.DB, rotated.session.account_id)
  const profile = await getProfile(ctx.env.DB, rotated.session.profile_id)
  if (!account || !profile) {
    return fail(401, 'invalid_refresh_token')
  }
  return sessionAnswer(ctx, account, profile, rotated.session, rotated.refreshToken, parsed.data.machineId)
}

export async function capabilitiesRoute(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  return json({
    cloud: cloudSummary(caller.account, caller.profile),
    organizations: [],
    capabilities: capabilities(ctx.now)
  })
}

const ProfileBody = z.object({
  orgId: z.string().max(128).optional(),
  name: z.string().max(200).optional(),
  refreshToken: z.string().min(1).max(256)
})

/** A new cloud profile for the caller's account, signed in with a session of its own. */
export async function profileRoute(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const parsed = ProfileBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const proof = await sessionForRefreshToken(ctx.env.DB, parsed.data.refreshToken, ctx.now)
  if (proof?.id !== caller.session.id) {
    return fail(403, 'recent_sign_in_required')
  }
  if (parsed.data.orgId) {
    // Blackfish Cloud has no teams yet.
    return fail(404, 'org_not_found')
  }
  const profile = await createProfile(ctx.env.DB, caller.account.id, parsed.data.name?.trim() || null, false, ctx.now)
  const created = await createSession(ctx.env.DB, caller.account.id, profile.id, caller.session.client_id, ctx.now)
  return sessionAnswer(ctx, caller.account, profile, created.session, created.refreshToken)
}

export async function orgRoute(ctx: Ctx): Promise<Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  return fail(404, 'org_not_found')
}

/** Ends the sign-in the refresh token belongs to; the bearer's own session too when it is valid. */
export async function logout(ctx: Ctx): Promise<Response> {
  let body: Record<string, unknown>
  try {
    body = await readJsonBody(ctx.request)
  } catch (error) {
    if (error instanceof HttpError) {
      return fail(error.status, error.code)
    }
    throw error
  }
  if (typeof body.refreshToken === 'string' && body.refreshToken.length <= 256) {
    const owner = await sessionForRefreshToken(ctx.env.DB, body.refreshToken, ctx.now)
    if (owner) {
      await revokeSession(ctx.env.DB, owner.id, 'logout', ctx.now)
    }
  }
  const caller = await authenticate(ctx)
  if (!(caller instanceof Response)) {
    await revokeSession(ctx.env.DB, caller.session.id, 'logout', ctx.now)
  }
  return json({})
}

/** The server sign-in probe: 200 for a client id this service signs in, 404 otherwise. */
export function clientProbe(ctx: Ctx, clientId: string): Response {
  return isDesktopClient(ctx.env, clientId) ? json({ clientId, serverSignIn: true }) : fail(404, 'unknown_client')
}
