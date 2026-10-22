-- Short-lived server-only PKCE verifier; browser state and cookie are hashed.
CREATE TABLE IF NOT EXISTS joyhouse_oauth_attempts (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS joyhouse_oauth_attempts_expiry_idx ON joyhouse_oauth_attempts(expires_at);
