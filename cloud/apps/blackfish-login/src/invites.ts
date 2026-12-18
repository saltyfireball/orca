// Sign-in by invite (BAD-1957, docs/blackfish-cloud.md "Invites"). An owner (an account the allow-list
// names itself) invites a person by GitHub login, numeric id or email. At GitHub's return a person not
// on the allow-list gets in when an unexpired, unrevoked invite names their login, id or any email
// GitHub verified; accepting records their account, and they stay admitted until it is revoked.
import { z } from 'zod'
import { authenticate, type Ctx } from './context'
import { randomToken } from './crypto'
import type { Env } from './env'
import { isAllowed, isOwner } from './github'
import { fail, json, readJsonBody } from './http'
import { revokeSession, type Account, type GitHubIdentity } from './store'

export const INVITE_DEFAULT_DAYS = 30
export const INVITE_MAX_DAYS = 365
/** Live (unrevoked) invites one owner may hold at once. */
export const INVITE_MAX_LIVE = 500
const DAY_MS = 24 * 60 * 60_000

export type InviteeKind = 'login' | 'id' | 'email'
export type Invitee = { kind: InviteeKind; value: string }

// GitHub's own login rule: letters, digits and single hyphens, 39 at most, no hyphen at either end.
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{1,63}$/

/** A GitHub login (a leading @ is dropped), `id:<number>` or an email, as stored; null when none. */
export function parseInvitee(raw: string): Invitee | null {
  const text = raw.trim().toLowerCase()
  const id = /^id:(\d{1,15})$/.exec(text)
  if (id) {
    return { kind: 'id', value: String(Number(id[1])) }
  }
  if (text.includes('@') && !text.startsWith('@')) {
    return text.length <= 320 && EMAIL.test(text) ? { kind: 'email', value: text } : null
  }
  const login = text.replace(/^@/, '')
  return GITHUB_LOGIN.test(login) ? { kind: 'login', value: login } : null
}

export function inviteeLabel(kind: string, value: string): string {
  return kind === 'id' ? `id:${value}` : value
}

type InviteRow = {
  id: string
  inviter_account_id: string
  invitee_kind: InviteeKind
  invitee: string
  source: string
  source_ref: string | null
  created_at: number
  expires_at: number
  accepted_at: number | null
  accepted_github_id: number | null
  accepted_account_id: string | null
  revoked_at: number | null
  accepted_login?: string | null
}

export type InviteStatus = 'pending' | 'accepted' | 'expired' | 'revoked'

function statusOf(row: InviteRow, now: number): InviteStatus {
  if (row.revoked_at !== null) {
    return 'revoked'
  }
  if (row.accepted_at !== null) {
    return 'accepted'
  }
  return row.expires_at <= now ? 'expired' : 'pending'
}

function view(row: InviteRow, now: number) {
  return {
    id: row.id,
    invitee: inviteeLabel(row.invitee_kind, row.invitee),
    kind: row.invitee_kind,
    source: row.source,
    sourceRef: row.source_ref,
    status: statusOf(row, now),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    acceptedLogin: row.accepted_login ?? null,
    revokedAt: row.revoked_at
  }
}

/** Pending invites that name this GitHub user: by login, id or any verified email. */
async function matchingPending(db: D1Database, user: GitHubIdentity, now: number): Promise<string[]> {
  const emails = [...new Set((user.verifiedEmails ?? []).filter(Boolean))].slice(0, 20)
  const emailClause = emails.length ? ` OR (invitee_kind = 'email' AND invitee IN (${emails.map(() => '?').join(', ')}))` : ''
  const rows = await db
    .prepare(
      `SELECT id FROM login_invites
       WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?
         AND ((invitee_kind = 'login' AND invitee = ?) OR (invitee_kind = 'id' AND invitee = ?)${emailClause})`
    )
    .bind(now, user.login.toLowerCase(), String(user.id), ...emails)
    .all<{ id: string }>()
  return rows.results.map((row) => row.id)
}

async function hasAcceptedInvite(db: D1Database, githubId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM login_invites WHERE accepted_github_id = ? AND revoked_at IS NULL LIMIT 1')
    .bind(githubId)
    .first<{ ok: number }>()
  return row !== null
}

export type Admission = { admitted: false } | { admitted: true; acceptInvites: string[] }

/** Whether this GitHub user may sign in: the allow-list, an invite they accepted, or a pending one. */
export async function admission(env: Env, user: GitHubIdentity, now: number): Promise<Admission> {
  if (isAllowed(env, user)) {
    return { admitted: true, acceptInvites: [] }
  }
  const pending = await matchingPending(env.DB, user, now)
  if (pending.length > 0 || (await hasAcceptedInvite(env.DB, user.id))) {
    return { admitted: true, acceptInvites: pending }
  }
  return { admitted: false }
}

/** Marks the invites used by `account` (one sign-in may use several owners' invites). */
export async function acceptInvites(db: D1Database, ids: readonly string[], account: Account, now: number): Promise<void> {
  if (ids.length === 0) {
    return
  }
  await db.batch(
    ids.map((id) =>
      db
        .prepare(
          `UPDATE login_invites SET accepted_at = ?, accepted_github_id = ?, accepted_account_id = ?
           WHERE id = ? AND accepted_at IS NULL AND revoked_at IS NULL`
        )
        .bind(now, account.github_id, account.id, id)
    )
  )
}

/** The signed-in caller when they are an owner; otherwise the answer to send. */
async function ownerCaller(ctx: Ctx): Promise<Account | Response> {
  const caller = await authenticate(ctx)
  if (caller instanceof Response) {
    return caller
  }
  const { account } = caller
  if (!isOwner(ctx.env, { id: account.github_id, login: account.github_login })) {
    return fail(403, 'not_an_owner')
  }
  return account
}

async function listFor(db: D1Database, inviterId: string): Promise<InviteRow[]> {
  const rows = await db
    .prepare(
      `SELECT login_invites.*, accounts.github_login AS accepted_login FROM login_invites
       LEFT JOIN accounts ON accounts.id = login_invites.accepted_account_id
       WHERE inviter_account_id = ? ORDER BY created_at DESC LIMIT 1000`
    )
    .bind(inviterId)
    .all<InviteRow>()
  return rows.results
}

const CreateBody = z.object({
  invitee: z.string().min(1).max(320),
  source: z.enum(['manual', 'bot-share']).default('manual'),
  sourceRef: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional(),
  expiresInDays: z.number().int().min(1).max(INVITE_MAX_DAYS).optional()
})

/** POST /v1/invites: makes an invite, or answers the live one that already names the same person. */
export async function createInvite(ctx: Ctx): Promise<Response> {
  const owner = await ownerCaller(ctx)
  if (owner instanceof Response) {
    return owner
  }
  const parsed = CreateBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const invitee = parseInvitee(parsed.data.invitee)
  if (!invitee) {
    return fail(400, 'invalid_invitee')
  }
  const sourceRef = parsed.data.sourceRef ?? null
  const db = ctx.env.DB
  const existing = await db
    .prepare(
      `SELECT * FROM login_invites
       WHERE inviter_account_id = ? AND invitee_kind = ? AND invitee = ? AND source = ? AND source_ref IS ?
         AND revoked_at IS NULL AND (accepted_at IS NOT NULL OR expires_at > ?)
       ORDER BY created_at DESC LIMIT 1`
    )
    .bind(owner.id, invitee.kind, invitee.value, parsed.data.source, sourceRef, ctx.now)
    .first<InviteRow>()
  if (existing) {
    return json({ invite: view(existing, ctx.now), created: false })
  }
  const live = await db
    .prepare('SELECT COUNT(*) AS n FROM login_invites WHERE inviter_account_id = ? AND revoked_at IS NULL AND (accepted_at IS NOT NULL OR expires_at > ?)')
    .bind(owner.id, ctx.now)
    .first<{ n: number }>()
  if ((live?.n ?? 0) >= INVITE_MAX_LIVE) {
    return fail(409, 'too_many_invites')
  }
  const row: InviteRow = {
    id: `inv_${randomToken(16)}`,
    inviter_account_id: owner.id,
    invitee_kind: invitee.kind,
    invitee: invitee.value,
    source: parsed.data.source,
    source_ref: sourceRef,
    created_at: ctx.now,
    expires_at: ctx.now + (parsed.data.expiresInDays ?? INVITE_DEFAULT_DAYS) * DAY_MS,
    accepted_at: null,
    accepted_github_id: null,
    accepted_account_id: null,
    revoked_at: null
  }
  await db
    .prepare(
      `INSERT INTO login_invites (id, inviter_account_id, invitee_kind, invitee, source, source_ref, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(row.id, row.inviter_account_id, row.invitee_kind, row.invitee, row.source, row.source_ref, row.created_at, row.expires_at)
    .run()
  return json({ invite: view(row, ctx.now), created: true }, 201)
}

/** GET /v1/invites: the caller's own invites, newest first. */
export async function listInvites(ctx: Ctx): Promise<Response> {
  const owner = await ownerCaller(ctx)
  if (owner instanceof Response) {
    return owner
  }
  const rows = await listFor(ctx.env.DB, owner.id)
  return json({ invites: rows.map((row) => view(row, ctx.now)) })
}

const RevokeBody = z.union([
  z.object({ id: z.string().regex(/^inv_[A-Za-z0-9_-]{1,64}$/) }),
  z.object({ invitee: z.string().min(1).max(320) })
])

/** POST /v1/invites/revoke: by id, or every live invite of the caller's that names the invitee. */
export async function revokeInvites(ctx: Ctx): Promise<Response> {
  const owner = await ownerCaller(ctx)
  if (owner instanceof Response) {
    return owner
  }
  const parsed = RevokeBody.safeParse(await readJsonBody(ctx.request))
  if (!parsed.success) {
    return fail(400, 'invalid_request')
  }
  const db = ctx.env.DB
  let revoked: Array<{ accepted_account_id: string | null }>
  if ('id' in parsed.data) {
    revoked = (
      await db
        .prepare('UPDATE login_invites SET revoked_at = ? WHERE id = ? AND inviter_account_id = ? AND revoked_at IS NULL RETURNING accepted_account_id')
        .bind(ctx.now, parsed.data.id, owner.id)
        .all<{ accepted_account_id: string | null }>()
    ).results
  } else {
    const invitee = parseInvitee(parsed.data.invitee)
    if (!invitee) {
      return fail(400, 'invalid_invitee')
    }
    revoked = (
      await db
        .prepare(
          `UPDATE login_invites SET revoked_at = ?
           WHERE inviter_account_id = ? AND invitee_kind = ? AND invitee = ? AND revoked_at IS NULL RETURNING accepted_account_id`
        )
        .bind(ctx.now, owner.id, invitee.kind, invitee.value)
        .all<{ accepted_account_id: string | null }>()
    ).results
  }
  const accounts = [...new Set(revoked.flatMap((row) => (row.accepted_account_id ? [row.accepted_account_id] : [])))]
  for (const accountId of accounts) {
    await endSignInsUnlessAdmitted(ctx.env, accountId, ctx.now)
  }
  return json({ revoked: revoked.length })
}

/** An account whose last invite is revoked is signed out everywhere, unless the allow-list names it. */
async function endSignInsUnlessAdmitted(env: Env, accountId: string, now: number): Promise<void> {
  const account = await env.DB.prepare('SELECT id, github_id, github_login FROM accounts WHERE id = ?')
    .bind(accountId)
    .first<{ id: string; github_id: number; github_login: string }>()
  if (!account || isAllowed(env, { id: account.github_id, login: account.github_login })) {
    return
  }
  if (await hasAcceptedInvite(env.DB, account.github_id)) {
    return
  }
  const sessions = await env.DB.prepare('SELECT id FROM sessions WHERE account_id = ? AND revoked_at IS NULL')
    .bind(accountId)
    .all<{ id: string }>()
  for (const session of sessions.results) {
    await revokeSession(env.DB, session.id, 'invite_revoked', now)
  }
}
