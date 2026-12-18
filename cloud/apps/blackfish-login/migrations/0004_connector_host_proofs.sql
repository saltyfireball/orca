-- BAD-1961: a connector token names a machine only for a caller that proves it holds the install's
-- connector host key (an Ed25519 key the desktop keeps beside its install id). Each proof's nonce is
-- spent once; a nonce is kept until its proof could no longer be fresh.
CREATE TABLE connector_proof_nonces (
  nonce_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX connector_proof_nonces_expiry ON connector_proof_nonces(expires_at);
