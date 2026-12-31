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
  // BAD-1917. Inside such a workspace, the repositories (GitHub) and teams (Linear) the person was
  // shown on that trip: an event in a private one reaches the account only when it is listed here.
  `CREATE TABLE IF NOT EXISTS access_scope (
    account_id TEXT NOT NULL,
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    container_id TEXT NOT NULL,
    PRIMARY KEY (account_id, source, workspace_id, container_id)
  )`,
  // BAD-1917. Whether a Slack person is in a channel, as conversations.members said, kept a short while.
  `CREATE TABLE IF NOT EXISTS slack_channel_members (
    team_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    members TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (team_id, channel_id)
  )`,
  // A connect trip, from start to redeem: state is the provider's OAuth state, result the one-time
  // code the browser hands back. secret holds what only the trip needs (PKCE verifier, a sealed
  // login, a GitHub user token until its install check, and what the sign-in proved, which nothing
  // else holds before the redeem, BAD-2304), encrypted; it is cleared at redeem.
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
  // A Linear agent session waiting for its answer, per conversation (organization:issue): the bot's
  // next reply there is posted as the session's response activity.
  `CREATE TABLE IF NOT EXISTS linear_sessions (
    conversation_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    at INTEGER NOT NULL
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
  // BAD-1987: the GitHub login a share not yet resolved was sent to (its shares row has no email).
  `CREATE TABLE IF NOT EXISTS share_logins (
    host_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    share_id TEXT NOT NULL,
    github_login TEXT NOT NULL,
    PRIMARY KEY (host_id, bot_id, share_id)
  )`,
  `CREATE INDEX IF NOT EXISTS share_logins_by_login ON share_logins (github_login)`,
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
  )`,
  // BAD-1927. A single-use link that installs the Linear app as an app user in a linked organization
  // (linear-app.ts); its PKCE verifier sealed with TOKEN_KEY.
  `CREATE TABLE IF NOT EXISTS linear_app_installs (
    state TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    verifier TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  )`,
  // BAD-1896. Request access: someone a bot does not take asked for it in Slack or Linear. One
  // pending row per (bot, workspace, person); the owner's link token is kept as its hash only.
  `CREATE TABLE IF NOT EXISTS access_requests (
    request_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    token_spent INTEGER NOT NULL DEFAULT 0,
    account_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    source TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    workspace_name TEXT NOT NULL DEFAULT '',
    requester_id TEXT NOT NULL,
    requester TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS access_requests_pending ON access_requests (account_id, bot_id, source, workspace_id, requester_id) WHERE state = 'pending'`,
  `CREATE INDEX IF NOT EXISTS access_requests_by_account ON access_requests (account_id, state)`,
  // BAD-1896. A bot's own posts (bots/<id>/posts, linear/comments, the actions route's post): one
  // per (host, bot, postId), so a retry answers the first.
  `CREATE TABLE IF NOT EXISTS bot_posts (
    host_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    result TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, bot_id, post_id)
  )`,
  // BAD-1896. The Slack card of one bot item's question cycle (item-ask-messages.ts).
  `CREATE TABLE IF NOT EXISTS item_asks (
    host_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    item_uid TEXT NOT NULL,
    account_id TEXT NOT NULL,
    cycle INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    ask_event_id INTEGER NOT NULL,
    state TEXT NOT NULL,
    conversation TEXT NOT NULL,
    team_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    thread_ts TEXT NOT NULL,
    message_ts TEXT,
    content TEXT NOT NULL,
    title TEXT NOT NULL,
    item_number INTEGER NOT NULL,
    answered INTEGER NOT NULL DEFAULT 0,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, bot_id, item_uid)
  )`,
  `CREATE INDEX IF NOT EXISTS item_asks_by_message ON item_asks (team_id, channel, message_ts)`,
  // BAD-1896. Cloud-hosted webhooks (webhook-routes.ts): a hook belongs to the host that minted it.
  // The key is kept as its hash (to check a call) and sealed with TOKEN_KEY (for reveal).
  `CREATE TABLE IF NOT EXISTS hooks (
    hook_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    automation_id TEXT NOT NULL,
    state TEXT NOT NULL,
    epoch INTEGER NOT NULL DEFAULT 0,
    key_hash TEXT NOT NULL,
    key_sealed TEXT NOT NULL,
    key_generation INTEGER NOT NULL DEFAULT 1,
    previous_key_hash TEXT,
    previous_key_expires_at INTEGER,
    adapter TEXT,
    secret_sealed TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS hooks_by_host ON hooks (host_id, bot_id)`,
  // A hook deleted while its host may still list its rule: the next hello's webhookTombstones.
  `CREATE TABLE IF NOT EXISTS hook_tombstones (
    hook_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS hook_calls (
    call_id TEXT PRIMARY KEY,
    hook_id TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    sample INTEGER NOT NULL DEFAULT 0,
    signature_valid INTEGER NOT NULL DEFAULT 1,
    dedupe_key TEXT,
    run_id TEXT,
    reason TEXT,
    epoch INTEGER NOT NULL,
    envelope TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS hook_calls_by_hook ON hook_calls (hook_id, received_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS hook_calls_dedupe ON hook_calls (hook_id, dedupe_key)`,
  // Refused, duplicate and over-budget requests, counted per hook and minute.
  `CREATE TABLE IF NOT EXISTS hook_refusals (
    hook_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    minute INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (hook_id, kind, minute)
  )`,
  // BAD-1896. The last message a person asked a bot with in a Slack thread, which the pickup and
  // finished reactions go on.
  `CREATE TABLE IF NOT EXISTS thread_asks (
    source TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (source, conversation_id)
  )`,
  // A webhook route's operationId, answered the same on a retry.
  `CREATE TABLE IF NOT EXISTS hook_operations (
    host_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    answer TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (host_id, operation_id)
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
