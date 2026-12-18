// Where GitHub returns the browser. A desktop sign-in goes back to the app's loopback listener with
// a code; a server sign-in shows the approval page instead.
import type { Ctx } from './context'
import { randomToken, sha256 } from './crypto'
import { AUTH_REQUEST_TTL_MS, issueAuthCode } from './desktop-auth'
import { githubIdentity } from './github'
import { acceptInvites, admission } from './invites'
import { redirect } from './http'
import { errorPage, escapeHtml, page } from './pages'
import { upsertAccount } from './store'
import { accountWithinLimit } from './rate-limit'
import { approvalPage } from './server-sign-in'

type AuthRequestRow = {
  id: string
  client_id: string
  redirect_uri: string | null
  code_challenge: string | null
  nonce: string | null
  state: string | null
  local_profile_id: string | null
  server_request_id: string | null
  expires_at: number
}

function backToApp(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

export async function githubCallback(ctx: Ctx): Promise<Response> {
  const params = new URL(ctx.request.url).searchParams
  const id = params.get('state') ?? ''
  // One use: the row goes whatever happens next.
  const row = id
    ? await ctx.env.DB.prepare('DELETE FROM auth_requests WHERE id = ? RETURNING *').bind(id).first<AuthRequestRow>()
    : null
  if (!row || row.expires_at <= ctx.now) {
    return errorPage('This sign-in has expired or was already used.')
  }
  const desktop = row.server_request_id === null && row.redirect_uri !== null
  const code = params.get('code')
  if (!code) {
    // The person said no on GitHub's page.
    return desktop
      ? redirect(backToApp(row.redirect_uri!, { error: 'access_denied', state: row.state ?? '' }))
      : errorPage('The sign-in was cancelled on GitHub.')
  }
  let user
  try {
    user = await githubIdentity(ctx.env, ctx.issuer, code)
  } catch {
    return desktop
      ? redirect(backToApp(row.redirect_uri!, { error: 'server_error', state: row.state ?? '' }))
      : errorPage('GitHub did not confirm who you are. Try again.', 502)
  }
  // BAD-1957: the allow-list, or an invite from an owner.
  const admitted = await admission(ctx.env, user, ctx.now)
  if (!admitted.admitted) {
    const link = desktop ? backToApp(row.redirect_uri!, { error: 'access_denied', state: row.state ?? '' }) : null
    return page(
      'Not open yet',
      `<p>The GitHub account <strong>${escapeHtml(user.login)}</strong> can't sign in to Blackfish Cloud yet.</p>` +
        '<p>Blackfish Cloud is open by invite. Ask the person who uses Blackfish to invite your GitHub name or email, then sign in again.</p>' +
        (link ? `<p><a class="button" href="${escapeHtml(link)}">Return to Blackfish</a></p>` : ''),
      403
    )
  }
  const account = await upsertAccount(ctx.env.DB, user, ctx.now)
  await acceptInvites(ctx.env.DB, admitted.acceptInvites, account, ctx.now)
  if (!(await accountWithinLimit(ctx.env, account.id))) {
    return errorPage('Too many sign-ins for this account. Wait a minute.', 429)
  }
  if (!desktop) {
    // The approval form proves it came from this browser: a fresh one-use token bound to the account.
    const approveToken = randomToken(32)
    const nextId = randomToken(32)
    await ctx.env.DB.prepare(
      `INSERT INTO auth_requests (id, client_id, server_request_id, approve_token_hash, account_id, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(nextId, row.client_id, row.server_request_id, await sha256(approveToken), account.id, ctx.now, ctx.now + AUTH_REQUEST_TTL_MS)
      .run()
    return approvalPage(ctx, row.server_request_id!, nextId, approveToken, account)
  }
  const authCode = await issueAuthCode(ctx, {
    accountId: account.id,
    clientId: row.client_id,
    redirectUri: row.redirect_uri!,
    codeChallenge: row.code_challenge!,
    nonce: row.nonce!,
    state: row.state!,
    localProfileId: row.local_profile_id
  })
  return redirect(backToApp(row.redirect_uri!, { code: authCode, state: row.state! }))
}
