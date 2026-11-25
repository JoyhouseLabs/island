-- The owner's switch for an island's discussions. Pausing ends the discussion
-- on now and keeps new ones from beginning; resuming lets the next begin at once.
CREATE TABLE society_settings (
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scene text NOT NULL DEFAULT 'island',
  paused boolean NOT NULL DEFAULT false,
  -- When the owner last asked for discussions to go on: the next may begin then.
  resumed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, scene)
);
