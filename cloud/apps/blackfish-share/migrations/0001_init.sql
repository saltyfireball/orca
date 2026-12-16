-- Share service metadata. File bodies live in R2: artifacts/<slug>/page.html and uploads/<id>.
-- An account is the login service's subject (`sub`); every owned row carries it.

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  display_name TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE artifacts (
  slug TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  title TEXT,
  original_file_name TEXT,
  source_content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  edit_token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX artifacts_owner ON artifacts (owner, created_at DESC, slug);
CREATE INDEX artifacts_expiry ON artifacts (expires_at) WHERE deleted_at IS NULL;

-- A replayed POST with the same Idempotency-Key gets the first answer back.
CREATE TABLE idempotency (
  owner TEXT NOT NULL,
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (owner, scope, key)
);

CREATE TABLE rate_counts (
  owner TEXT NOT NULL,
  bucket TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (owner, bucket, window_start)
);

-- Skill, skill bundle and bot packages share one table and one name space per owner.
CREATE TABLE packages (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX packages_live_name ON packages (owner, name) WHERE deleted_at IS NULL;

CREATE TABLE versions (
  package_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  package_digest TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  compressed_bytes INTEGER NOT NULL,
  release_notes TEXT NOT NULL,
  manifest TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  published_at TEXT NOT NULL,
  PRIMARY KEY (package_id, version_id)
);

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expected_sha256 TEXT NOT NULL,
  expected_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  received_at TEXT,
  package_id TEXT,
  version_id TEXT
);

-- A share link. Skill links follow the newest version unless pinned; a bot package has one
-- canonical link, always pinned. Revoked links stay as rows so a stopped id never comes back.
CREATE TABLE shares (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL,
  pinned_version_id TEXT,
  canonical INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX shares_owner ON shares (owner, created_at DESC);
CREATE INDEX shares_package ON shares (package_id);

CREATE TABLE grants (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
