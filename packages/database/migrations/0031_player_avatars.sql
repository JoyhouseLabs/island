-- Account appearance is independent of worlds, checkpoints and purchase records.
-- No browser-local outfits or historical world payloads are imported.
CREATE TABLE IF NOT EXISTS player_avatars (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  avatar jsonb NOT NULL CHECK (jsonb_typeof(avatar) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
