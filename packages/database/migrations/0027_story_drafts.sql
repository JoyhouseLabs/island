CREATE TABLE story_drafts (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  story jsonb NOT NULL CHECK (jsonb_typeof(story) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX story_drafts_owner_updated ON story_drafts(owner_id, updated_at DESC);
