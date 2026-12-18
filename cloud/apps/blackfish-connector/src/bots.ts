// BAD-1893. What a host's hello says about its bots and itself, kept in D1 so a mention in a source
// finds the host whose bot it names, and a teammate finds the bots shared with them.
import type { ConnectorBot, ConnectorHelloRequest } from '../../../packages/connector-contract/src/hello-messages'
import type { HostIdentity } from './directory'
import { ensureSchema } from './schema'

export type HostedBot = { hostId: string; accountId: string; bot: ConnectorBot }

/** Records the hello: the host's own fields always, its bots and their shares when it lists them. */
export async function saveHello(db: D1Database, host: HostIdentity, hello: ConnectorHelloRequest): Promise<void> {
  await ensureSchema(db)
  const statements = [
    db
      .prepare(
        `INSERT INTO host_hellos (host_id, account_id, host_name, owner_name, host_key, features, at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (host_id) DO UPDATE SET host_name = excluded.host_name, owner_name = excluded.owner_name,
           host_key = excluded.host_key, features = excluded.features, at = excluded.at`
      )
      .bind(host.hostId, host.accountId, hello.hostName, hello.ownerName ?? null, hello.hostKey ?? null, JSON.stringify(hello.features), Date.now())
  ]
  if (hello.bots !== undefined) {
    statements.push(db.prepare('DELETE FROM bots WHERE host_id = ?').bind(host.hostId))
    const listed = new Set<string>()
    for (const bot of hello.bots) {
      listed.add(bot.id)
      statements.push(
        db.prepare('INSERT INTO bots (host_id, account_id, bot_id, body) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(host.hostId, host.accountId, bot.id, JSON.stringify(bot))
      )
      const shares = bot.sharedWith ?? []
      const ids = shares.map((share) => share.shareId)
      // The hello's list replaces the cloud's for the bot; a share kept keeps its declined and resolved marks.
      statements.push(
        db
          .prepare(`DELETE FROM shares WHERE host_id = ? AND bot_id = ? AND share_id NOT IN (SELECT value FROM json_each(?))`)
          .bind(host.hostId, bot.id, JSON.stringify(ids)),
        // BAD-1987: a GitHub share's login is the hello's, and goes with its share.
        db.prepare('DELETE FROM share_logins WHERE host_id = ? AND bot_id = ?').bind(host.hostId, bot.id)
      )
      for (const share of shares) {
        statements.push(
          db
            .prepare(
              `INSERT INTO shares (share_id, host_id, owner_account_id, bot_id, account_id, email) VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT (host_id, bot_id, share_id) DO UPDATE SET
                 account_id = COALESCE(excluded.account_id, shares.account_id), email = excluded.email`
            )
            .bind(share.shareId, host.hostId, host.accountId, bot.id, 'accountId' in share ? share.accountId : null, 'email' in share ? share.email : null)
        )
        if ('githubLogin' in share) {
          statements.push(
            db.prepare('INSERT INTO share_logins (host_id, bot_id, share_id, github_login) VALUES (?, ?, ?, ?)').bind(host.hostId, bot.id, share.shareId, share.githubLogin)
          )
        }
      }
    }
    // Shares of bots the host no longer lists go with them.
    statements.push(
      db.prepare(`DELETE FROM shares WHERE host_id = ? AND bot_id NOT IN (SELECT value FROM json_each(?))`).bind(host.hostId, JSON.stringify([...listed])),
      db.prepare(`DELETE FROM share_logins WHERE host_id = ? AND bot_id NOT IN (SELECT value FROM json_each(?))`).bind(host.hostId, JSON.stringify([...listed]))
    )
  }
  await db.batch(statements)
}

/** Every bot the hosts of these accounts listed. */
export async function botsOf(db: D1Database, accountIds: readonly string[]): Promise<HostedBot[]> {
  if (accountIds.length === 0) {
    return []
  }
  await ensureSchema(db)
  const { results } = await db
    .prepare('SELECT host_id, account_id, body FROM bots WHERE account_id IN (SELECT value FROM json_each(?)) ORDER BY host_id, bot_id')
    .bind(JSON.stringify(accountIds))
    .all<{ host_id: string; account_id: string; body: string }>()
  return results.map((row) => ({ hostId: row.host_id, accountId: row.account_id, bot: JSON.parse(row.body) as ConnectorBot }))
}

/** One bot of one host, or null. */
export async function hostedBot(db: D1Database, hostId: string, botId: string): Promise<HostedBot | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT host_id, account_id, body FROM bots WHERE host_id = ? AND bot_id = ?')
    .bind(hostId, botId)
    .first<{ host_id: string; account_id: string; body: string }>()
  return row ? { hostId: row.host_id, accountId: row.account_id, bot: JSON.parse(row.body) as ConnectorBot } : null
}

export type HostHello = { hostId: string; accountId: string; hostName: string; ownerName: string | null; hostKey: string | null; features: string[] }

export async function hostHello(db: D1Database, hostId: string): Promise<HostHello | null> {
  await ensureSchema(db)
  const row = await db
    .prepare('SELECT * FROM host_hellos WHERE host_id = ?')
    .bind(hostId)
    .first<{ host_id: string; account_id: string; host_name: string; owner_name: string | null; host_key: string | null; features: string }>()
  return row
    ? {
        hostId: row.host_id,
        accountId: row.account_id,
        hostName: row.host_name,
        ownerName: row.owner_name,
        hostKey: row.host_key,
        features: JSON.parse(row.features) as string[]
      }
    : null
}
