CREATE TABLE physics_imports (
 scene_id uuid NOT NULL REFERENCES physics_scenes(id) ON DELETE CASCADE,
 command_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES users(id),
 fingerprint text NOT NULL,
 layout_revision integer NOT NULL,
 result jsonb NOT NULL,
 backup jsonb,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scene_id,command_id)
);
CREATE INDEX physics_imports_recent ON physics_imports(scene_id,created_at DESC);
