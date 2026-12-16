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
  )`,
  // BAD-1893. A person an account linked through a connect trip: who they are in the source
  // (GitHub: workspace_id ''), and the bot their requests go to when a request names none.
  `CREATE TABLE IF NOT EXISTS links (
    account_id TEXT NOT NULL,
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    workspace_name TEXT NOT NULL DEFAULT '',
    url_key TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    default_bot_id TEXT,
    linked_at INTEGER NOT NULL,
    PRIMARY KEY (account_id, source, workspace_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS links_by_place ON links (source, workspace_id)`,
  // Workspaces (GitHub installations, Linear organizations, Slack teams) an account proved its
  // person belongs to on a connect trip: their events reach its hosts too, not only the owner's.
  `CREATE TABLE IF NOT EXISTS access (
    account_id TEXT NOT NULL,
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (account_id, source, workspace_id)
  )`,
  `CREATE INDEX IF NOT EXISTS access_by_place ON access (source, workspace_id)`,
  // A connect trip, from start to redeem: state is the provider's OAuth state, result the one-time
  // code the browser hands back. secret holds what only the trip needs (PKCE verifier, a sealed
  // login, a GitHub user token until its install check), encrypted; it is cleared at redeem.
  `CREATE TABLE IF NOT EXISTS connect_trips (
    state TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    source TEXT NOT NULL,
    start TEXT NOT NULL,
    secret TEXT,
    result TEXT UNIQUE,
    outcome TEXT,
    used INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  // The bots each host's last hello listed (hello.bots), per host, so a mention finds its host.
  `CREATE TABLE IF NOT EXISTS bots (
    host_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (host_id, bot_id)
  )`,
  `CREATE INDEX IF NOT EXISTS bots_by_account ON bots (account_id)`,
  // What each host's last hello said about itself, for shares (owner name, the key held messages
  // are sealed to, whether it takes shares).
  `CREATE TABLE IF NOT EXISTS host_hellos (
    host_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    host_name TEXT NOT NULL,
    owner_name TEXT,
    host_key TEXT,
    features TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  // A bot's conversation in a source thread: which host and bot answer it, and where to post.
  `CREATE TABLE IF NOT EXISTS threads (
    source TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    target TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (source, conversation_id)
  )`,
  // A reply posted once per (host, replyId), so a retry answers the same message.
  `CREATE TABLE IF NOT EXISTS replies (
    host_id TEXT NOT NULL,
    reply_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, reply_id)
  )`,
  // Bot shares (share-messages.ts): one row per (host, bot, share) the host's hello lists.
  `CREATE TABLE IF NOT EXISTS shares (
    share_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    account_id TEXT,
    email TEXT,
    declined INTEGER NOT NULL DEFAULT 0,
    resolved_sent INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (host_id, bot_id, share_id)
  )`,
  `CREATE INDEX IF NOT EXISTS shares_by_account ON shares (account_id)`,
  `CREATE INDEX IF NOT EXISTS shares_by_email ON shares (email)`,
  `CREATE INDEX IF NOT EXISTS shares_by_id ON shares (share_id)`,
  `CREATE TABLE IF NOT EXISTS share_offers (
    host_id TEXT NOT NULL,
    share_id TEXT NOT NULL,
    device_key TEXT NOT NULL,
    sealed_offer TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, share_id, device_key)
  )`,
  `CREATE TABLE IF NOT EXISTS share_devices (
    host_id TEXT NOT NULL,
    share_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    credential_hash TEXT NOT NULL UNIQUE,
    PRIMARY KEY (host_id, share_id, device_id)
  )`,
  `CREATE TABLE IF NOT EXISTS share_held (
    host_id TEXT NOT NULL,
    share_id TEXT NOT NULL,
    client_message_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    delivery_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, share_id, client_message_id)
  )`,
  // A token the cloud posts with in one workspace (a Linear app token, a Slack bot token), set by
  // the operator, encrypted with TOKEN_KEY.
  `CREATE TABLE IF NOT EXISTS post_tokens (
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    token TEXT NOT NULL,
    PRIMARY KEY (source, workspace_id)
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
