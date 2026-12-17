// BAD-1893. The people an account linked on connect trips (links), the workspaces those trips
// proved it belongs to (access), and the bot a linked person's requests go to by default.
import { ensureSchema } from './schema'

// A GitHub person is not in a workspace; the links contract names theirs 'github.com'.
export const GITHUB_LINK_WORKSPACE = 'github.com'

export type LinkRow = {
  accountId: string
  source: string
  workspaceId: string
  workspaceName: string
  urlKey: string
  userId: string
  name: string
  defaultBotId: string | null
  linkedAt: number
}

type RawLink = {
  account_id: string
  source: string
  workspace_id: string
  workspace_name: string
  url_key: string
  user_id: string
  name: string
  default_bot_id: string | null
  linked_at: number
}

const fromRaw = (row: RawLink): LinkRow => ({
  accountId: row.account_id,
  source: row.source,
  workspaceId: row.workspace_id,
  workspaceName: row.workspace_name,
  urlKey: row.url_key,
  userId: row.user_id,
  name: row.name,
  defaultBotId: row.default_bot_id,
  linkedAt: row.linked_at
})

/** Links (or refreshes) one person; a link the account already has keeps its default bot. */
export async function link(
  db: D1Database,
  row: Omit<LinkRow, 'defaultBotId' | 'linkedAt'>
): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO links (account_id, source, workspace_id, workspace_name, url_key, user_id, name, linked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account_id, source, workspace_id, user_id) DO UPDATE SET
         workspace_name = excluded.workspace_name, url_key = excluded.url_key, name = excluded.name`
    )
    .bind(row.accountId, row.source, row.workspaceId, row.workspaceName, row.urlKey, row.userId, row.name, Date.now())
    .run()
}

/** The account's links, oldest first, optionally of one source. */
export async function linksOf(db: D1Database, accountId: string, source?: string): Promise<LinkRow[]> {
  await ensureSchema(db)
  const { results } = await (source
    ? db.prepare('SELECT * FROM links WHERE account_id = ? AND source = ? ORDER BY linked_at, user_id').bind(accountId, source)
    : db.prepare('SELECT * FROM links WHERE account_id = ? ORDER BY source, linked_at, user_id').bind(accountId)
  ).all<RawLink>()
  return results.map(fromRaw)
}

/** Unlinks matching links of the account (and the workspace access they gave); how many went. */
export async function unlink(
  db: D1Database,
  accountId: string,
  match: { source: string; workspaceId?: string; userId?: string }
): Promise<number> {
  await ensureSchema(db)
  const where = ['account_id = ?', 'source = ?']
  const args: string[] = [accountId, match.source]
  if (match.workspaceId !== undefined) {
    where.push('workspace_id = ?')
    args.push(match.workspaceId)
  }
  if (match.userId !== undefined) {
    where.push('user_id = ?')
    args.push(match.userId)
  }
  const removed = await db.prepare(`DELETE FROM links WHERE ${where.join(' AND ')}`).bind(...args).run()
  // Access goes with the last link that proved it: GitHub's by user, the others by workspace.
  const accessWhere = ['account_id = ?', 'source = ?']
  const accessArgs: string[] = [accountId, match.source]
  if (match.source === 'github') {
    if (match.userId !== undefined) {
      accessWhere.push('user_id = ?')
      accessArgs.push(match.userId)
    }
  } else if (match.workspaceId !== undefined) {
    accessWhere.push('workspace_id = ?')
    accessArgs.push(match.workspaceId)
  }
  await db
    .prepare(
      `DELETE FROM access WHERE ${accessWhere.join(' AND ')}
         AND NOT EXISTS (SELECT 1 FROM links l WHERE l.account_id = access.account_id AND l.source = access.source
           AND l.user_id = access.user_id AND (access.source = 'github' OR l.workspace_id = access.workspace_id))`
    )
    .bind(...accessArgs)
    .run()
  return removed.meta.changes ?? 0
}

/** Sets the default bot of the account's links that match; false when it has none there. */
export async function setDefaultBot(
  db: D1Database,
  accountId: string,
  match: { source: string; workspaceId?: string; userId?: string },
  botId: string | null
): Promise<boolean> {
  await ensureSchema(db)
  const where = ['account_id = ?', 'source = ?']
  const args: (string | null)[] = [botId, accountId, match.source]
  if (match.workspaceId !== undefined) {
    where.push('workspace_id = ?')
    args.push(match.workspaceId)
  }
  if (match.userId !== undefined) {
    where.push('user_id = ?')
    args.push(match.userId)
  }
  const result = await db.prepare(`UPDATE links SET default_bot_id = ? WHERE ${where.join(' AND ')}`).bind(...args).run()
  return (result.meta.changes ?? 0) > 0
}

/** Records that the account's person `userId` belongs to this workspace. */
export async function grantAccess(db: D1Database, accountId: string, source: string, workspaceId: string, userId: string): Promise<void> {
  await ensureSchema(db)
  await db
    .prepare(
      `INSERT INTO access (account_id, source, workspace_id, user_id, at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, source, workspace_id) DO UPDATE SET user_id = excluded.user_id, at = excluded.at`
    )
    .bind(accountId, source, workspaceId, userId, Date.now())
    .run()
}

/**
 * BAD-1917. Replaces the containers (GitHub repository ids, Linear team ids) the account's person was
 * shown in one workspace on their latest connect trip.
 */
export async function setAccessScope(db: D1Database, accountId: string, source: 'github' | 'linear', workspaceId: string, containers: readonly string[]): Promise<void> {
  await ensureSchema(db)
  const clear = db.prepare('DELETE FROM access_scope WHERE account_id = ? AND source = ? AND workspace_id = ?').bind(accountId, source, workspaceId)
  const add = [...new Set(containers)].map((container) =>
    db.prepare('INSERT INTO access_scope (account_id, source, workspace_id, container_id) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(accountId, source, workspaceId, container)
  )
  await db.batch([clear, ...add])
}

/** BAD-1917. The containers of one workspace the account's person proved they see. */
export async function accessScope(db: D1Database, accountId: string, source: string, workspaceId: string): Promise<Set<string>> {
  await ensureSchema(db)
  const { results } = await db
    .prepare('SELECT container_id FROM access_scope WHERE account_id = ? AND source = ? AND workspace_id = ?')
    .bind(accountId, source, workspaceId)
    .all<{ container_id: string }>()
  return new Set(results.map((row) => row.container_id))
}

/** Every account that may hear a workspace's events, with its own person there ('' when unknown). */
export async function accountsIn(
  db: D1Database,
  source: string,
  workspaceId: string,
  owner: { accountId: string; ownerUserId: string | null } | null
): Promise<{ accountId: string; userId: string }[]> {
  await ensureSchema(db)
  const { results } = await db
    .prepare('SELECT account_id, user_id FROM access WHERE source = ? AND workspace_id = ? ORDER BY at')
    .bind(source, workspaceId)
    .all<{ account_id: string; user_id: string }>()
  const out = new Map<string, string>()
  if (owner) {
    out.set(owner.accountId, owner.ownerUserId ?? '')
  }
  for (const row of results) {
    if (!out.has(row.account_id) || out.get(row.account_id) === '') {
      out.set(row.account_id, row.user_id)
    }
  }
  return [...out].map(([accountId, userId]) => ({ accountId, userId }))
}

/** The workspaces of one source the account proved it belongs to. */
export async function accessOf(db: D1Database, accountId: string, source: string): Promise<{ workspaceId: string; userId: string }[]> {
  await ensureSchema(db)
  const { results } = await db
    .prepare('SELECT workspace_id, user_id FROM access WHERE account_id = ? AND source = ? ORDER BY at')
    .bind(accountId, source)
    .all<{ workspace_id: string; user_id: string }>()
  return results.map((row) => ({ workspaceId: row.workspace_id, userId: row.user_id }))
}
