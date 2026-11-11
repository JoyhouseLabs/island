-- Independent material economy: never imports legacy collections or Credit.
CREATE TABLE starlight_play (
  world_id uuid PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Durable receipts: replay protection must outlive resource cooldowns.
CREATE TABLE starlight_actions (
  world_id uuid NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  action_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  request_hash text NOT NULL,
  revision integer NOT NULL,
  message text NOT NULL,
  material_delta jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (world_id, action_id)
);
CREATE INDEX starlight_actions_actor_idx ON starlight_actions(actor_id, created_at);
