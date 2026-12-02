-- Email accounts: signing up and logging in with an address and a password,
-- so a deployment does not need WeChat. One row per user. The address is kept
-- trimmed and lower-case, and is also the subject of the user's `email` row in
-- auth_identities. verified_at is set only after the owner opens the
-- confirmation mail, which needs a mail server; without one it stays empty
-- and the account works all the same.
CREATE TABLE IF NOT EXISTS email_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One-use tokens mailed to an address: confirming it, or resetting its
-- password. Only the hash is stored. A token is spent by deleting its row,
-- so it cannot be used twice whatever the timing.
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('verify', 'reset')),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS email_tokens_expiry_idx ON email_tokens(expires_at);
