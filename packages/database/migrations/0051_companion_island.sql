CREATE TABLE companion_island_links (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  world_id uuid NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  device_hash text NOT NULL UNIQUE REFERENCES guided_devices(token_hash) ON DELETE CASCADE,
  producer_hash text NOT NULL,
  sequence integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 0,
  snapshot jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,world_id)
);
