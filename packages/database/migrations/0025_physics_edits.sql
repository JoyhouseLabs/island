-- Durable receipts are independent of ephemeral connection/lease IDs.
CREATE TABLE IF NOT EXISTS physics_layout_edits (
  scene_id uuid NOT NULL REFERENCES physics_scenes(id) ON DELETE CASCADE,
  command_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  fingerprint text NOT NULL,
  layout_revision integer NOT NULL CHECK (layout_revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scene_id, command_id)
);
