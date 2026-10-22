-- Account home selection is independent of historical world formats.
CREATE TABLE IF NOT EXISTS physics_homes (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  world_id uuid NOT NULL UNIQUE REFERENCES physics_worlds(id) ON DELETE CASCADE
);
