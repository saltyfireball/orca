// D1 reads and writes for accounts, profiles, sessions, refresh tokens and hosts.
import { randomToken, sha256 } from './crypto'

export const REFRESH_TTL_MS = 90 * 24 * 60 * 60_000
/** A spent refresh token still rotates within this window (a client that never saw the answer). */
export const REFRESH_GRACE_MS = 60_000
/** A host idle this long may be claimed by another account. */
export const HOST_IDLE_RELEASE_MS = 30 * 24 * 60 * 60_000

export type Account = {
  id: string
  github_id: number
  github_login: string
  email: string
  display_name: string | null
  created_at: number
}

export type Profile = { id: string; account_id: string; name: string | null; created_at: number }

export type GitHubIdentity = {
  id: number
  login: string
  email: string
  name: string | null
  /** Every address GitHub verified, lowercased (BAD-1957: invites by email). */
  verifiedEmails?: string[]
}

/** The account for a GitHub user, created on first sign-in; its id never changes afterwards. */
export async function upsertAccount(db: D1Database, user: GitHubIdentity, now = Date.now()): Promise<Account> {
  const existing = await db.prepare('SELECT * FROM accounts WHERE github_id = ?').bind(user.id).first<Account>()
  if (existing) {
    await db
      .prepare('UPDATE accounts SET github_login = ?, email = ?, display_name = ?, updated_at = ? WHERE id = ?')
      .bind(user.login, user.email, user.name, now, existing.id)
      .run()
    return { ...existing, github_login: user.login, email: user.email, display_name: user.name }
  }
  const account: Account = {
    id: `acct_${randomToken(16)}`,
    github_id: user.id,
    github_login: user.login,
    email: user.email,
    display_name: user.name,
    created_at: now
  }
  await db
    .prepare(
      'INSERT INTO accounts (id, github_id, github_login, email, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(account.id, account.github_id, account.github_login, account.email, account.display_name, now, now)
    .run()
  return account
}

export function getAccount(db: D1Database, id: string): Promise<Account | null> {
  return db.prepare('SELECT * FROM accounts WHERE id = ?').bind(id).first<Account>()
}

export async function defaultProfile(db: D1Database, accountId: string, now = Date.now()): Promise<Profile> {
  const found = await db
    .prepare('SELECT * FROM profiles WHERE account_id = ? AND is_default = 1')
    .bind(accountId)
    .first<Profile>()
  return found ?? createProfile(db, accountId, null, true, now)
}

export async function createProfile(
  db: D1Database,
  accountId: string,
  name: string | null,
  isDefault = false,
  now = Date.now()
): Promise<Profile> {
  const profile: Profile = { id: `prof_${randomToken(16)}`, account_id: accountId, name, created_at: now }
  await db
    .prepare('INSERT INTO profiles (id, account_id, name, is_default, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(profile.id, accountId, name, isDefault ? 1 : 0, now)
    .run()
  return profile
}

export function getProfile(db: D1Database, id: string): Promise<Profile | null> {
  return db.prepare('SELECT * FROM profiles WHERE id = ?').bind(id).first<Profile>()
}

export type Session = {
  id: string
  account_id: string
  profile_id: string
  client_id: string
  revoked_at: number | null
  // When the person signed in (kept across refreshes); read from the row.
  created_at?: number
}

/** A new sign-in and its first refresh token. */
export async function createSession(
  db: D1Database,
  accountId: string,
  profileId: string,
  clientId: string,
  now = Date.now()
): Promise<{ session: Session; refreshToken: string }> {
  const session: Session = {
    id: `sess_${randomToken(16)}`,
    account_id: accountId,
    profile_id: profileId,
    client_id: clientId,
    revoked_at: null
  }
  await db
    .prepare(
      'INSERT INTO sessions (id, account_id, profile_id, client_id, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .bind(session.id, accountId, profileId, clientId, now, now)
    .run()
  return { session, refreshToken: await issueRefreshToken(db, session.id, now) }
}

async function issueRefreshToken(db: D1Database, sessionId: string, now: number): Promise<string> {
  const token = `bfr_${randomToken(32)}`
  await db
    .prepare('INSERT INTO refresh_tokens (token_hash, session_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), sessionId, now, now + REFRESH_TTL_MS)
    .run()
  return token
}

export function getLiveSession(db: D1Database, id: string): Promise<Session | null> {
  return db.prepare('SELECT * FROM sessions WHERE id = ? AND revoked_at IS NULL').bind(id).first<Session>()
}

type RefreshRow = { token_hash: string; session_id: string; expires_at: number; rotated_at: number | null }

export type RotateResult =
  | { status: 'rotated'; session: Session; refreshToken: string }
  | { status: 'invalid' }

/**
 * Spends a refresh token for a new one in the same session. A token spent within REFRESH_GRACE_MS
 * rotates again (the client lost the first answer); a later replay means it leaked, so the whole
 * session is revoked.
 */
export async function rotateRefreshToken(db: D1Database, token: string, now = Date.now()): Promise<RotateResult> {
  const hash = await sha256(token)
  const row = await db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').bind(hash).first<RefreshRow>()
  if (!row || row.expires_at <= now) {
    return { status: 'invalid' }
  }
  const session = await getLiveSession(db, row.session_id)
  if (!session) {
    return { status: 'invalid' }
  }
  if (row.rotated_at !== null && now - row.rotated_at > REFRESH_GRACE_MS) {
    await revokeSession(db, session.id, 'refresh_token_replayed', now)
    return { status: 'invalid' }
  }
  if (row.rotated_at === null) {
    // Only the first spender marks it; a concurrent second one falls into the grace path above.
    await db
      .prepare('UPDATE refresh_tokens SET rotated_at = ? WHERE token_hash = ? AND rotated_at IS NULL')
      .bind(now, hash)
      .run()
  }
  await db.prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').bind(now, session.id).run()
  return { status: 'rotated', session, refreshToken: await issueRefreshToken(db, session.id, now) }
}

/** The live session a refresh token belongs to, without spending it. */
export async function sessionForRefreshToken(db: D1Database, token: string, now = Date.now()): Promise<Session | null> {
  const row = await db
    .prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?')
    .bind(await sha256(token))
    .first<RefreshRow>()
  if (!row || row.expires_at <= now || row.rotated_at !== null) {
    return null
  }
  return getLiveSession(db, row.session_id)
}

export async function revokeSession(db: D1Database, sessionId: string, reason: string, now = Date.now()): Promise<void> {
  await db
    .prepare('UPDATE sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(now, reason, sessionId)
    .run()
}

export type HostKind = 'relay' | 'machine'

/**
 * Records that `accountId` uses the host. A host another account used within HOST_IDLE_RELEASE_MS
 * is refused, so one account can never get tokens for another's relay host or install.
 */
export async function claimHost(
  db: D1Database,
  kind: HostKind,
  hostId: string,
  accountId: string,
  publicKey: string | null,
  now = Date.now()
): Promise<boolean> {
  const row = await db
    .prepare('SELECT account_id, last_seen_at FROM hosts WHERE kind = ? AND host_id = ?')
    .bind(kind, hostId)
    .first<{ account_id: string; last_seen_at: number }>()
  if (row && row.account_id !== accountId && now - row.last_seen_at < HOST_IDLE_RELEASE_MS) {
    return false
  }
  await db
    .prepare(
      `INSERT INTO hosts (kind, host_id, account_id, public_key, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, host_id) DO UPDATE SET account_id = excluded.account_id, public_key = excluded.public_key,
         first_seen_at = CASE WHEN hosts.account_id = excluded.account_id THEN hosts.first_seen_at ELSE excluded.first_seen_at END,
         last_seen_at = excluded.last_seen_at`
    )
    .bind(kind, hostId, accountId, publicKey, now, now)
    .run()
  return true
}

export type MachineClaim = 'claimed' | 'owned_elsewhere' | 'key_mismatch'

/**
 * BAD-1961: claims an install for the account whose caller proved `publicKey` (connector-host-proof.ts).
 * Its own account keeps it with the same key, or adopts the key where the row has none yet (a claim
 * made before proofs); a different key needs `replaceKey` (a reset right after a fresh sign-in).
 * Another account takes it only once it has been idle HOST_IDLE_RELEASE_MS, and never while it holds
 * a different key. One statement, so two callers racing for a new row cannot both win.
 */
export async function claimMachine(
  db: D1Database,
  machineId: string,
  accountId: string,
  publicKey: string,
  replaceKey: boolean,
  now = Date.now()
): Promise<MachineClaim> {
  const written = await db
    .prepare(
      `INSERT INTO hosts (kind, host_id, account_id, public_key, first_seen_at, last_seen_at) VALUES ('machine', ?1, ?2, ?3, ?4, ?4)
       ON CONFLICT (kind, host_id) DO UPDATE SET account_id = excluded.account_id, public_key = excluded.public_key,
         first_seen_at = CASE WHEN hosts.account_id = excluded.account_id THEN hosts.first_seen_at ELSE excluded.first_seen_at END,
         last_seen_at = excluded.last_seen_at
       WHERE (hosts.account_id = excluded.account_id AND (hosts.public_key IS NULL OR hosts.public_key = excluded.public_key OR ?5 = 1))
          OR (hosts.account_id <> excluded.account_id AND (hosts.public_key IS NULL OR hosts.public_key = excluded.public_key) AND hosts.last_seen_at <= ?6)`
    )
    .bind(machineId, accountId, publicKey, now, replaceKey ? 1 : 0, now - HOST_IDLE_RELEASE_MS)
    .run()
  if (written.meta.changes > 0) {
    return 'claimed'
  }
  return (await machineOwner(db, machineId)) === accountId ? 'key_mismatch' : 'owned_elsewhere'
}

/** The account an install is claimed by, or null; claims nothing. */
export async function machineOwner(db: D1Database, machineId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT account_id FROM hosts WHERE kind = 'machine' AND host_id = ?")
    .bind(machineId)
    .first<{ account_id: string }>()
  return row?.account_id ?? null
}

/** Deletes the account and everything that belongs to it (profiles, sessions, tokens, hosts, invites it made). */
export async function deleteAccount(db: D1Database, accountId: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM refresh_tokens WHERE session_id IN (SELECT id FROM sessions WHERE account_id = ?)').bind(accountId),
    db.prepare('DELETE FROM sessions WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM auth_codes WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM hosts WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM relay_host_challenges WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM profiles WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM login_invites WHERE inviter_account_id = ?').bind(accountId),
    db.prepare('UPDATE login_invites SET accepted_account_id = NULL WHERE accepted_account_id = ?').bind(accountId),
    db.prepare('UPDATE server_sign_in_requests SET account_id = NULL WHERE account_id = ?').bind(accountId),
    db.prepare('DELETE FROM accounts WHERE id = ?').bind(accountId)
  ])
}
