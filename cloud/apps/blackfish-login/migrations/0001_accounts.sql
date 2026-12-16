-- Blackfish sign-in (BAD-1888): accounts are GitHub users; profiles, sessions and hosts belong to one.
-- Every token is stored as its SHA-256 only. Times are epoch milliseconds.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  github_id INTEGER NOT NULL UNIQUE,
  github_login TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A cloud profile (cloudProfileId): an account has a default one and may make more.
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX profiles_account ON profiles(account_id);

-- A browser sign-in on its way through GitHub. `id` is the state GitHub hands back.
CREATE TABLE auth_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT,
  code_challenge TEXT,
  nonce TEXT,
  state TEXT,
  local_profile_id TEXT,
  server_request_id TEXT,
  approve_token_hash TEXT,
  account_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- A one-use authorization code, redeemed at /v1/desktop/auth/session with its PKCE verifier.
CREATE TABLE auth_codes (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  nonce TEXT NOT NULL,
  state TEXT NOT NULL,
  local_profile_id TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

-- One sign-in: the refresh-token family. Revoking it ends every token minted from it.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_reason TEXT
);
CREATE INDEX sessions_account ON sessions(account_id);

-- Refresh tokens rotate on every use; a spent one replayed after the grace revokes its session.
CREATE TABLE refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  rotated_at INTEGER
);
CREATE INDEX refresh_tokens_session ON refresh_tokens(session_id);

-- Hosts an account owns: relay hosts (by the id derived from their key) and installs (machine id).
CREATE TABLE hosts (
  kind TEXT NOT NULL,
  host_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (kind, host_id)
);
CREATE INDEX hosts_account ON hosts(account_id);

-- Server sign-in: a host without a browser asks, a person approves in a browser, the host polls.
CREATE TABLE server_sign_in_requests (
  id TEXT PRIMARY KEY,
  claim_token_hash TEXT NOT NULL,
  user_code TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  state TEXT NOT NULL,
  nonce TEXT NOT NULL,
  machine_label TEXT NOT NULL,
  machine_platform TEXT NOT NULL,
  local_profile_id TEXT,
  status TEXT NOT NULL,
  account_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_poll_at INTEGER
);
