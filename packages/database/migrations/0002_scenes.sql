-- Each scene reuses the revision, lease and idempotency machinery of a world.
-- Parent links distinguish child scenes from the user's top-level islands.
CREATE TABLE IF NOT EXISTS world_scenes (
  parent_id uuid NOT NULL REFERENCES worlds(id),
  scene_key text NOT NULL CHECK(scene_key IN ('garden')),
  world_id uuid NOT NULL UNIQUE REFERENCES worlds(id),
  PRIMARY KEY(parent_id, scene_key),
  CHECK(parent_id <> world_id)
);
