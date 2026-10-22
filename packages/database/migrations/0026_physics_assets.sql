ALTER TABLE shop_furniture ADD COLUMN IF NOT EXISTS physics_scene_id uuid REFERENCES physics_scenes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS shop_furniture_physics_scene ON shop_furniture(physics_scene_id);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='shop_furniture_single_location') THEN
    ALTER TABLE shop_furniture ADD CONSTRAINT shop_furniture_single_location CHECK (world_id IS NULL OR physics_scene_id IS NULL);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS physics_creations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  version integer NOT NULL CHECK(version BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS physics_creations_owner ON physics_creations(user_id);
CREATE TABLE IF NOT EXISTS physics_creation_versions (
  definition_id uuid NOT NULL REFERENCES physics_creations(id),
  version integer NOT NULL CHECK(version BETWEEN 1 AND 100),
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(definition_id,version)
);
CREATE TABLE IF NOT EXISTS physics_creation_saves (
  user_id uuid NOT NULL REFERENCES users(id),
  key uuid NOT NULL,
  fingerprint text NOT NULL,
  definition_id uuid NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY(user_id,key),
  FOREIGN KEY(definition_id,version) REFERENCES physics_creation_versions(definition_id,version)
);
