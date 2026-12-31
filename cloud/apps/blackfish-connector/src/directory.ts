// The directory's reads and writes (schema.ts). Every account is one person; hosts and installations
// belong to accounts, so nothing here assumes a single user.
import { ensureSchema } from './schema'

// email: the account's verified email from its login token, which resolves bot share invites (BAD-1893).
// BAD-1987: githubLogin and githubId, from the same token, resolve bot shares sent to that login.
export type HostIdentity = {
  accountId: string
  hostId: string
  email?: string
  githubLogin?: string
  githubId?: string
}

export type Installation = {
  source: string
  workspaceId: string
  accountId: string
  ownerUserId: string | null
  webhookSecret: string | null
  mentionNames: string[]
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The host an operator-issued key belongs to, or null. */
export async function hostByKey(db: D1Database, key: string): Promise<HostIdentity | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT id, account_id FROM hosts WHERE key_hash = ?')
    .bind(await sha256Hex(key))
    .first<{ id: string; account_id: string }>()
  return row ? { accountId: row.account_id, hostId: row.id } : null
}

/** Records a token-signed-in account and host the first time they are seen (or their GitHub id). */
export async function rememberTokenHost(
  db: D1Database,
  identity: HostIdentity,
  githubUserId: string | null
): Promise<void> {
  await ensureSchema(db)
  const now = Date.now()
  await db.batch([
    db
      .prepare(
        `INSERT INTO accounts (id, github_user_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET github_user_id = COALESCE(excluded.github_user_id, accounts.github_user_id)`
      )
      .bind(identity.accountId, githubUserId, now),
    db
      .prepare(
        'INSERT INTO hosts (id, account_id, created_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING'
      )
      .bind(identity.hostId, identity.accountId, now)
  ])
}

export async function createAccount(
  db: D1Database,
  account: { id: string; githubUserId?: string | undefined; name?: string | undefined }
): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO accounts (id, github_user_id, name, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET github_user_id = excluded.github_user_id, name = excluded.name`
    )
    .bind(account.id, account.githubUserId ?? null, account.name ?? '', Date.now())
    .run()
}

export async function accountExists(db: D1Database, accountId: string): Promise<boolean> {
  await ensureSchema(db)
  return (
    (await db.prepare('SELECT 1 AS one FROM accounts WHERE id = ?').bind(accountId).first()) !==
    null
  )
}

/** The name the operator gave an account; '' for one made by a login token. */
export async function accountName(db: D1Database, accountId: string): Promise<string> {
  await ensureSchema(db)
  return (
    (
      await db
        .prepare('SELECT name FROM accounts WHERE id = ?')
        .bind(accountId)
        .first<{ name: string }>()
    )?.name ?? ''
  )
}

/** A new host with a fresh key; the key is answered once and only its hash is kept. */
export async function createKeyedHost(
  db: D1Database,
  accountId: string,
  name: string
): Promise<{ hostId: string; key: string }> {
  await ensureSchema(db)
  const random = new Uint8Array(32)
  crypto.getRandomValues(random)
  const key = `bfk_${btoa(String.fromCharCode(...random))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')}`
  const hostId = `key:${crypto.randomUUID()}`
  await db
    .prepare(
      'INSERT INTO hosts (id, account_id, name, key_hash, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .bind(hostId, accountId, name, await sha256Hex(key), Date.now())
    .run()
  return { hostId, key }
}

export async function deleteHost(db: D1Database, hostId: string): Promise<boolean> {
  await ensureSchema(db)
  const result = await db.prepare('DELETE FROM hosts WHERE id = ?').bind(hostId).run()
  return (result.meta.changes ?? 0) > 0
}

export async function upsertInstallation(
  db: D1Database,
  row: {
    source: string
    workspaceId: string
    workspaceName?: string | undefined
    accountId?: string | null | undefined
    ownerUserId?: string | null | undefined
    webhookSecret?: string | null | undefined
    mentionNames?: string[] | undefined
  }
): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO installations (source, workspace_id, workspace_name, account_id, owner_user_id, webhook_secret, mention_names, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (source, workspace_id) DO UPDATE SET
         workspace_name = CASE WHEN excluded.workspace_name = '' THEN installations.workspace_name ELSE excluded.workspace_name END,
         account_id = COALESCE(excluded.account_id, installations.account_id),
         owner_user_id = COALESCE(excluded.owner_user_id, installations.owner_user_id),
         webhook_secret = COALESCE(excluded.webhook_secret, installations.webhook_secret),
         mention_names = COALESCE(excluded.mention_names, installations.mention_names)`
    )
    .bind(
      row.source,
      row.workspaceId,
      row.workspaceName ?? '',
      row.accountId ?? null,
      row.ownerUserId ?? null,
      row.webhookSecret ?? null,
      row.mentionNames ? row.mentionNames.join(',') : null,
      Date.now()
    )
    .run()
}

export async function deleteInstallation(
  db: D1Database,
  source: string,
  workspaceId: string
): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare('DELETE FROM installations WHERE source = ? AND workspace_id = ?')
    .bind(source, workspaceId)
    .run()
}

/** The installation and the account its events go to; null when no account owns it (yet). */
export async function installation(
  db: D1Database,
  source: string,
  workspaceId: string
): Promise<Installation | null> {
  await ensureSchema(db)
  const row = await db
    .prepare(
      `SELECT i.source, i.workspace_id, i.owner_user_id, i.webhook_secret, i.mention_names,
              COALESCE(i.account_id, (SELECT a.id FROM accounts a WHERE i.source = 'github' AND a.github_user_id = i.owner_user_id)) AS account_id
       FROM installations i WHERE i.source = ? AND i.workspace_id = ?`
    )
    .bind(source, workspaceId)
    .first<{
      source: string
      workspace_id: string
      account_id: string | null
      owner_user_id: string | null
      webhook_secret: string | null
      mention_names: string | null
    }>()
  if (!row?.account_id) {
    return null
  }
  return {
    source: row.source,
    workspaceId: row.workspace_id,
    accountId: row.account_id,
    ownerUserId: row.owner_user_id,
    webhookSecret: row.webhook_secret,
    mentionNames: (row.mention_names ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
  }
}

/** The webhook secret recorded for one installation, before its event is trusted. */
export async function installationSecret(
  db: D1Database,
  source: string,
  workspaceId: string
): Promise<string | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT webhook_secret FROM installations WHERE source = ? AND workspace_id = ?')
    .bind(source, workspaceId)
    .first<{ webhook_secret: string | null }>()
  return row?.webhook_secret ?? null
}

export async function hostsOf(db: D1Database, accountId: string): Promise<string[]> {
  await ensureSchema(db)
  const { results } = await db
    .prepare('SELECT id FROM hosts WHERE account_id = ?')
    .bind(accountId)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}

/** True the first time a source's delivery id is seen; a retry of it is false. Ids older than a week are forgotten. */
export async function firstSighting(
  db: D1Database,
  source: string,
  deliveryId: string
): Promise<boolean> {
  await ensureSchema(db)
  const now = Date.now()
  const result = await db
    .prepare(
      'INSERT INTO ingress_seen (source, delivery_id, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
    )
    .bind(source, deliveryId, now)
    .run()
  if (Math.random() < 0.01) {
    await db
      .prepare('DELETE FROM ingress_seen WHERE at < ?')
      .bind(now - 7 * 24 * 60 * 60 * 1000)
      .run()
  }
  return (result.meta.changes ?? 0) > 0
}

/** Forgets a sighting, so a delivery that failed to route is taken again on the source's retry. */
export async function forgetSighting(
  db: D1Database,
  source: string,
  deliveryId: string
): Promise<void> {
  await db
    .prepare('DELETE FROM ingress_seen WHERE source = ? AND delivery_id = ?')
    .bind(source, deliveryId)
    .run()
}

export type OwnedInstallation = {
  source: string
  workspaceId: string
  workspaceName: string
  ownerUserId: string | null
  createdAt: number
}

/** The installations whose events go to one account, oldest first. */
export async function installationsOf(
  db: D1Database,
  accountId: string
): Promise<OwnedInstallation[]> {
  await ensureSchema(db)
  const { results } = await db
    .prepare(
      `SELECT i.source, i.workspace_id, i.workspace_name, i.owner_user_id, i.created_at FROM installations i
       WHERE i.account_id = ?1
          OR (i.account_id IS NULL AND i.source = 'github'
              AND i.owner_user_id = (SELECT a.github_user_id FROM accounts a WHERE a.id = ?1))
       ORDER BY i.created_at`
    )
    .bind(accountId)
    .all<{
      source: string
      workspace_id: string
      workspace_name: string
      owner_user_id: string | null
      created_at: number
    }>()
  return results.map((row) => ({
    source: row.source,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    ownerUserId: row.owner_user_id,
    createdAt: row.created_at
  }))
}
