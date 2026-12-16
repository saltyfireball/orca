// The directory (D1): accounts, their hosts, and which account owns each source installation. Created
// on first use, so a fresh database (local or production) needs no separate migration step. A change
// to a table adds a statement here that is safe to run again.
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    github_user_id TEXT UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  // A host signs in with a login service token (key_hash null) or with an operator-issued key,
  // kept only as its SHA-256.
  `CREATE TABLE IF NOT EXISTS hosts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    key_hash TEXT UNIQUE,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS hosts_by_account ON hosts (account_id)`,
  // One row per GitHub installation, Linear organization or Slack team: its events go to the hosts
  // of account_id. owner_user_id is the account's own user in that source (rules' fromOwner). A
  // GitHub installation is recorded when it is made, before its installer may have signed in: with
  // no account_id its events go to the account whose github_user_id is owner_user_id.
  `CREATE TABLE IF NOT EXISTS installations (
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    workspace_name TEXT NOT NULL DEFAULT '',
    account_id TEXT,
    owner_user_id TEXT,
    webhook_secret TEXT,
    mention_names TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (source, workspace_id)
  )`,
  // Each source retries a delivery it saw no 2xx for; one id is routed once.
  `CREATE TABLE IF NOT EXISTS ingress_seen (
    source TEXT NOT NULL,
    delivery_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (source, delivery_id)
  )`
]

const ready = new WeakMap<D1Database, Promise<void>>()

export function ensureSchema(db: D1Database): Promise<void> {
  let done = ready.get(db)
  if (!done) {
    done = db
      .batch(STATEMENTS.map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((error: unknown) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, done)
  }
  return done
}
