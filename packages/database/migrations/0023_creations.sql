-- Author-owned definitions and immutable revisions; scene instances cache a verified revision.
CREATE TABLE IF NOT EXISTS creation_definitions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS creation_definitions_owner ON creation_definitions(user_id);
CREATE TABLE IF NOT EXISTS creation_versions (
  definition_id uuid NOT NULL REFERENCES creation_definitions(id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  blueprint jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(definition_id, version)
);
CREATE TABLE IF NOT EXISTS creation_save_requests (
  user_id uuid NOT NULL REFERENCES users(id),
  key uuid NOT NULL,
  request_hash text NOT NULL,
  definition_id uuid NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY(user_id, key),
  FOREIGN KEY(definition_id, version) REFERENCES creation_versions(definition_id, version)
);
