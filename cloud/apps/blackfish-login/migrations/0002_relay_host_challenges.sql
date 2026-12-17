-- BAD-1925: a relay token goes only to a caller that proves it holds the host's private key. Each
-- challenge is one use and lives two minutes; its key is a throwaway X25519 key made for it alone.

CREATE TABLE relay_host_challenges (
  nonce_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  relay_host_id TEXT NOT NULL,
  server_private_jwk TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX relay_host_challenges_expiry ON relay_host_challenges(expires_at);
