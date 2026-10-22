-- New worlds only. No legacy snapshot conversion or business-data deletion.
CREATE TABLE IF NOT EXISTS physics_worlds (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  sharing text NOT NULL DEFAULT 'private' CHECK (sharing IN ('private','link')),
  share_token text,
  interactive boolean NOT NULL DEFAULT false,
  access_revision integer NOT NULL DEFAULT 1 CHECK (access_revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((sharing = 'link') = (share_token IS NOT NULL)),
  CHECK (sharing = 'link' OR NOT interactive)
);
CREATE INDEX IF NOT EXISTS physics_worlds_owner ON physics_worlds(owner_id, created_at);
CREATE TABLE IF NOT EXISTS physics_scenes (
  id uuid PRIMARY KEY,
  world_id uuid NOT NULL REFERENCES physics_worlds(id) ON DELETE CASCADE,
  scene_key text NOT NULL,
  layout jsonb NOT NULL CHECK (layout->>'schemaVersion' = '4'),
  layout_revision integer NOT NULL DEFAULT 1 CHECK (layout_revision > 0),
  checkpoint jsonb,
  checkpoint_revision integer NOT NULL DEFAULT 0 CHECK (checkpoint_revision >= 0),
  authority_epoch uuid,
  saved_at timestamptz,
  UNIQUE(world_id, scene_key)
);

-- Access revocations reach every API process after the transaction commits.
CREATE OR REPLACE FUNCTION island_notify_access_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'sessions' THEN
    PERFORM pg_notify('island_access_changed', json_build_object('kind','session','id',OLD.token_hash,'expiresAt',CASE WHEN TG_OP='UPDATE' THEN NEW.expires_at ELSE NULL END)::text);
    RETURN OLD;
  ELSIF TG_TABLE_NAME = 'physics_worlds' THEN
    IF NEW.access_revision IS DISTINCT FROM OLD.access_revision THEN
      PERFORM pg_notify('island_access_changed', json_build_object('kind','physics','id',NEW.id,'revision',NEW.access_revision)::text);
    END IF;
  ELSIF TG_TABLE_NAME = 'worlds' THEN
    IF NEW.sharing IS DISTINCT FROM OLD.sharing OR NEW.share_token IS DISTINCT FROM OLD.share_token THEN
      PERFORM pg_notify('island_access_changed', json_build_object('kind','world','id',NEW.id,'token',NEW.share_token)::text);
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS island_session_revocation ON sessions;
CREATE TRIGGER island_session_revocation AFTER DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION island_notify_access_change();
DROP TRIGGER IF EXISTS island_physics_access ON physics_worlds;
CREATE TRIGGER island_physics_access AFTER UPDATE ON physics_worlds FOR EACH ROW EXECUTE FUNCTION island_notify_access_change();
DROP TRIGGER IF EXISTS island_world_access ON worlds;
CREATE TRIGGER island_world_access AFTER UPDATE OF sharing,share_token ON worlds FOR EACH ROW EXECUTE FUNCTION island_notify_access_change();
DROP TRIGGER IF EXISTS island_session_expiry_changed ON sessions;
CREATE TRIGGER island_session_expiry_changed AFTER UPDATE OF expires_at ON sessions FOR EACH ROW EXECUTE FUNCTION island_notify_access_change();
