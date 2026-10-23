CREATE TABLE physics_forage_claims (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claim_id uuid NOT NULL,
  scene_id uuid NOT NULL REFERENCES physics_scenes(id) ON DELETE CASCADE,
  spot_id text NOT NULL CHECK (length(spot_id) BETWEEN 1 AND 80),
  item_id text NOT NULL,
  ready_at timestamptz NOT NULL,
  picked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, claim_id)
);
CREATE INDEX physics_forage_recent ON physics_forage_claims(user_id, scene_id, spot_id, picked_at DESC);
