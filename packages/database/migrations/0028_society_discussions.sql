-- Animal society: one row per discussion attempt on an island. Accepted rows
-- are played by every browser from start_at. Rejected model output is kept for
-- admin review and is never shown to players.
CREATE TABLE society_discussions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scene text NOT NULL DEFAULT 'island',
  topic text NOT NULL,
  spot text NOT NULL,
  participants jsonb NOT NULL CHECK (jsonb_typeof(participants) = 'array'),
  turns jsonb CHECK (turns IS NULL OR jsonb_typeof(turns) = 'array'),
  source text NOT NULL CHECK (source IN ('model', 'curated')),
  accepted boolean NOT NULL,
  reject_reason text,
  raw_output text,
  start_at timestamptz,
  end_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    accepted OR (turns IS NULL AND start_at IS NULL AND end_at IS NULL)
  ),
  CHECK (
    NOT accepted
    OR (
      turns IS NOT NULL
      AND start_at IS NOT NULL
      AND end_at IS NOT NULL
      AND end_at > start_at
    )
  )
);
CREATE INDEX society_discussions_island
  ON society_discussions(owner_id, scene, created_at DESC);
