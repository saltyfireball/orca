// Server sign-in (orca-cloud-server-sign-in-requests.ts on the host): a host with no browser asks
// for a request, a person opens the link, signs in with GitHub and approves, and the host's poll
// gets a code it redeems with the PKCE verifier that never left it.
import { z } from 'zod'
import type { Ctx } from './context'
import { randomToken, sha256, timingSafeEqual, userCode } from './crypto'
import { isDesktopClient } from './env'
import { githubAuthorizeUrl, githubConfigured } from './github'
import { fail, json, readJsonBody, redirect } from './http'
import { AUTH_REQUEST_TTL_MS, issueAuthCode } from './desktop-auth'
import { errorPage, escapeHtml, page } from './pages'
import type { Account } from './store'

export const SERVER_REQUEST_TTL_MS = 10 * 60_000
export const POLL_INTERVAL_SECONDS = 5

type RequestRow = {
  id: string
  claim_token_hash: string
  user_code: string
  client_id: string
  code_challenge: string
  state: string
  nonce: string
  machine_label: string
  machine_platform: string
  local_profile_id: string | null
  status: 'pending' | 'approved' | 'denied' | 'redeemed' | 'closed'
  account_id: string | null
  expires_at: number
  last_poll_at: number | null
}

// Move-warning fields an upstream host may add are accepted and ignored (no account moves here).
const StartBody = z.object({
  clientId: z.string().min(1).max(128),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  codeChallengeMethod: z.literal('S256'),
  state: z.string().min(1).max(512),
  nonce: z.string().min(1).max(512),
  scope: z.string().max(512),
  machineLabel: z.string().max(256),
  machinePlatform: z.string().max(32),
  localProfileId: z.string().max(128)
})

export function doneUri(ctx: Ctx): string {
  return `${ctx.issuer}/server-sign-in/done`
}

export async function startRequest(ctx: Ctx): Promise<Response> {
  const parsed = StartBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success || !isDesktopClient(ctx.env, parsed.data.clientId)) {
    return fail(400, 'invalid_request')
  }
  if (!githubConfigured(ctx.env)) {
    return fail(503, 'temporarily_unavailable')
  }
  const body = parsed.data
  const id = `ssr_${randomToken(16)}`
  const claimToken = randomToken(32)
  const code = userCode()
  await ctx.env.DB.prepare(
    `INSERT INTO server_sign_in_requests (id, claim_token_hash, user_code, client_id, code_challenge, state, nonce,
       machine_label, machine_platform, local_profile_id, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
  )
    .bind(
      id,
      await sha256(claimToken),
      code,
      body.clientId,
      body.codeChallenge,
      body.state,
      body.nonce,
      body.machineLabel || 'A server',
      body.machinePlatform,
      body.localProfileId || null,
      ctx.now,
      ctx.now + SERVER_REQUEST_TTL_MS
    )
    .run()
  const verificationUrl = new URL(`${ctx.issuer}/server-sign-in`)
  verificationUrl.searchParams.set('code', code)
  return json(
    {
      requestId: id,
      claimToken,
      userCode: code,
      verificationUrl: verificationUrl.toString(),
      intervalSeconds: POLL_INTERVAL_SECONDS,
      expiresInSeconds: SERVER_REQUEST_TTL_MS / 1000
    },
    201
  )
}

const ClaimBody = z.object({ requestId: z.string().min(1).max(64), claimToken: z.string().min(1).max(128) })

async function claimed(ctx: Ctx): Promise<RequestRow | null> {
  const parsed = ClaimBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return null
  }
  const row = await ctx.env.DB.prepare('SELECT * FROM server_sign_in_requests WHERE id = ?')
    .bind(parsed.data.requestId)
    .first<RequestRow>()
  return row && timingSafeEqual(row.claim_token_hash, await sha256(parsed.data.claimToken)) ? row : null
}

export async function pollRequest(ctx: Ctx): Promise<Response> {
  const row = await claimed(ctx)
  if (!row) {
    return fail(404, 'unknown_request')
  }
  if (row.status === 'denied') {
    return json({ status: 'denied' })
  }
  if (row.expires_at <= ctx.now || row.status === 'redeemed' || row.status === 'closed') {
    return json({ status: 'expired' })
  }
  if (row.status === 'approved' && row.account_id) {
    // Handed out once: the row moves on before the code leaves.
    const moved = await ctx.env.DB.prepare(
      "UPDATE server_sign_in_requests SET status = 'redeemed' WHERE id = ? AND status = 'approved'"
    )
      .bind(row.id)
      .run()
    if (moved.meta.changes !== 1) {
      return json({ status: 'expired' })
    }
    const code = await issueAuthCode(ctx, {
      accountId: row.account_id,
      clientId: row.client_id,
      redirectUri: doneUri(ctx),
      codeChallenge: row.code_challenge,
      nonce: row.nonce,
      state: row.state,
      localProfileId: row.local_profile_id
    })
    return json({ status: 'approved', code, redirectUri: doneUri(ctx) })
  }
  const tooSoon = row.last_poll_at !== null && ctx.now - row.last_poll_at < (POLL_INTERVAL_SECONDS - 1) * 1000
  await ctx.env.DB.prepare('UPDATE server_sign_in_requests SET last_poll_at = ? WHERE id = ?').bind(ctx.now, row.id).run()
  return tooSoon ? json({ status: 'slow_down', intervalSeconds: POLL_INTERVAL_SECONDS * 2 }) : json({ status: 'pending' })
}

export async function closeRequest(ctx: Ctx): Promise<Response> {
  const row = await claimed(ctx)
  if (!row) {
    return fail(404, 'unknown_request')
  }
  await ctx.env.DB.prepare(
    "UPDATE server_sign_in_requests SET status = 'closed' WHERE id = ? AND status IN ('pending', 'approved')"
  )
    .bind(row.id)
    .run()
  return json({})
}

async function pendingByCode(ctx: Ctx, code: string | null): Promise<RequestRow | null> {
  if (!code || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
    return null
  }
  const row = await ctx.env.DB.prepare("SELECT * FROM server_sign_in_requests WHERE user_code = ? AND status = 'pending'")
    .bind(code)
    .first<RequestRow>()
  return row && row.expires_at > ctx.now ? row : null
}

function describe(row: RequestRow): string {
  return `<p>A server is asking to sign in to Blackfish Cloud:</p><ul><li>Machine: <strong>${escapeHtml(row.machine_label)}</strong> (${escapeHtml(row.machine_platform)})</li><li>Code: <code>${escapeHtml(row.user_code)}</code></li></ul><p>${WHERE_THE_CODE_IS}</p>`
}

// BAD-1949: a sign-in started from the Blackfish app (Sign in on <server>) shows its code there, not
// on the server, which may have no screen. The code ties this page to the sign-in the person started:
// a link someone else sent shows a code nowhere they can see, so they stop here.
export const WHERE_THE_CODE_IS =
  'Continue only if you started this sign-in yourself and the same code shows where you started it: in the Blackfish app on your computer, where you clicked Sign in for this machine, or in the terminal where you ran the sign-in. If you see this code nowhere, deny it.'

/** The link the host prints. */
export async function verificationPage(ctx: Ctx): Promise<Response> {
  const code = new URL(ctx.request.url).searchParams.get('code')?.trim().toUpperCase() ?? null
  const row = await pendingByCode(ctx, code)
  if (!row) {
    return errorPage('This server sign-in has expired or was already used.', 404)
  }
  return page(
    'Sign in a server',
    `${describe(row)}<form method="get" action="/server-sign-in/start"><input type="hidden" name="code" value="${escapeHtml(row.user_code)}"><button class="primary" type="submit">Continue with GitHub</button></form>`
  )
}

export async function startBrowser(ctx: Ctx): Promise<Response> {
  const row = await pendingByCode(ctx, new URL(ctx.request.url).searchParams.get('code'))
  if (!row) {
    return errorPage('This server sign-in has expired or was already used.', 404)
  }
  if (!githubConfigured(ctx.env)) {
    return errorPage('Sign-in is not available right now.', 503)
  }
  const id = randomToken(32)
  await ctx.env.DB.prepare(
    'INSERT INTO auth_requests (id, client_id, server_request_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, row.client_id, row.id, ctx.now, ctx.now + AUTH_REQUEST_TTL_MS)
    .run()
  return redirect(githubAuthorizeUrl(ctx.env, ctx.issuer, id))
}

/** Shown once GitHub said who the person is. */
export async function approvalPage(
  ctx: Ctx,
  requestId: string,
  decisionId: string,
  approveToken: string,
  account: Account
): Promise<Response> {
  const row = await ctx.env.DB.prepare('SELECT * FROM server_sign_in_requests WHERE id = ?').bind(requestId).first<RequestRow>()
  if (!row || row.status !== 'pending' || row.expires_at <= ctx.now) {
    return errorPage('This server sign-in has expired or was already used.', 404)
  }
  const hidden = `<input type="hidden" name="id" value="${escapeHtml(decisionId)}"><input type="hidden" name="token" value="${escapeHtml(approveToken)}">`
  return page(
    'Approve this server?',
    `${describe(row)}<p>It will be signed in as <strong>${escapeHtml(account.github_login)}</strong>.</p>` +
      `<form method="post" action="/server-sign-in/decide">${hidden}<button class="primary" name="decision" value="approve" type="submit">Approve</button><button name="decision" value="deny" type="submit">Deny</button></form>`
  )
}

export async function decide(ctx: Ctx): Promise<Response> {
  const form = await ctx.request.formData().catch(() => null)
  const id = form?.get('id')
  const token = form?.get('token')
  const decision = form?.get('decision')
  if (typeof id !== 'string' || typeof token !== 'string' || (decision !== 'approve' && decision !== 'deny')) {
    return errorPage('This approval form is not valid.')
  }
  const grant = await ctx.env.DB.prepare('DELETE FROM auth_requests WHERE id = ? RETURNING *')
    .bind(id)
    .first<{ server_request_id: string | null; approve_token_hash: string | null; account_id: string | null; expires_at: number }>()
  if (
    !grant?.server_request_id ||
    !grant.account_id ||
    !grant.approve_token_hash ||
    grant.expires_at <= ctx.now ||
    !timingSafeEqual(grant.approve_token_hash, await sha256(token))
  ) {
    return errorPage('This approval has expired or was already used.')
  }
  const status = decision === 'approve' ? 'approved' : 'denied'
  const moved = await ctx.env.DB.prepare(
    "UPDATE server_sign_in_requests SET status = ?, account_id = ? WHERE id = ? AND status = 'pending' AND expires_at > ?"
  )
    .bind(status, decision === 'approve' ? grant.account_id : null, grant.server_request_id, ctx.now)
    .run()
  if (moved.meta.changes !== 1) {
    return errorPage('This server sign-in has expired or was already used.')
  }
  return decision === 'approve'
    ? page('Server approved', '<p>The server finishes signing in by itself. You can close this tab.</p>')
    : page('Sign-in denied', '<p>The server was not signed in. You can close this tab.</p>')
}

export function donePage(): Response {
  return page('Blackfish sign-in', '<p>The server finishes signing in by itself. You can close this tab.</p>')
}

/** Paste mode: the browser leg ends here and shows the code and state to paste into the server. */
export function codePage(ctx: Ctx): Response {
  const params = new URL(ctx.request.url).searchParams
  const code = params.get('code')
  const state = params.get('state')
  if (params.get('error') || !code || !state) {
    return errorPage('The sign-in did not finish. Start it again on the server.')
  }
  return page(
    'Paste this into the server',
    `<p>Copy both lines into the server's sign-in prompt.</p><p>Code: <code>${escapeHtml(code)}</code></p><p>State: <code>${escapeHtml(state)}</code></p>`
  )
}
