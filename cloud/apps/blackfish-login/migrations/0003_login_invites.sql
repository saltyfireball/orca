-- BAD-1957: sign-in by invite. An owner (an account on ALLOWED_GITHUB_USERS) invites a person by GitHub
-- login, numeric id or email; that person may sign in while the invite is unexpired and unrevoked, and
-- stays admitted once it is accepted until it is revoked. Times are epoch milliseconds.

CREATE TABLE login_invites (
  id TEXT PRIMARY KEY,
  inviter_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- login (lowercased), id (the numeric GitHub id as text) or email (lowercased).
  invitee_kind TEXT NOT NULL,
  invitee TEXT NOT NULL,
  -- manual (Settings, the CLI) or bot-share (a bot's share list); source_ref is the bot id for bot-share.
  source TEXT NOT NULL,
  source_ref TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  accepted_at INTEGER,
  accepted_github_id INTEGER,
  accepted_account_id TEXT,
  revoked_at INTEGER
);
CREATE INDEX login_invites_invitee ON login_invites(invitee_kind, invitee);
CREATE INDEX login_invites_inviter ON login_invites(inviter_account_id);
CREATE INDEX login_invites_accepted ON login_invites(accepted_github_id);
