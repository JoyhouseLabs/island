-- Additive migration. Layout remains worlds.snapshot (schemaVersion 3).
CREATE TABLE IF NOT EXISTS scene_content_state (
 scene_world_id uuid PRIMARY KEY REFERENCES worlds(id), content_revision integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scene_collections (
 id uuid PRIMARY KEY, scene_world_id uuid NOT NULL REFERENCES worlds(id), revision integer NOT NULL DEFAULT 1,
 UNIQUE(id,scene_world_id)
);
CREATE TABLE IF NOT EXISTS scene_documents (
 id uuid PRIMARY KEY, scene_world_id uuid NOT NULL REFERENCES worlds(id), kind text NOT NULL CHECK(kind IN ('note','notebook')),
 title text NOT NULL, revision integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz, UNIQUE(id,scene_world_id)
);
CREATE INDEX IF NOT EXISTS scene_documents_page ON scene_documents(scene_world_id,created_at,id);
CREATE TABLE IF NOT EXISTS scene_document_entries (
 id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES scene_documents(id), position integer NOT NULL,
 text text NOT NULL, revision integer NOT NULL DEFAULT 1, UNIQUE(document_id,position)
);
CREATE TABLE IF NOT EXISTS scene_collection_entries (
 collection_id uuid NOT NULL, document_id uuid PRIMARY KEY, scene_world_id uuid NOT NULL, position integer NOT NULL,
 FOREIGN KEY(collection_id,scene_world_id) REFERENCES scene_collections(id,scene_world_id),
 FOREIGN KEY(document_id,scene_world_id) REFERENCES scene_documents(id,scene_world_id), UNIQUE(collection_id,position)
);
CREATE TABLE IF NOT EXISTS scene_content_revisions (
 id bigserial PRIMARY KEY, scene_world_id uuid NOT NULL REFERENCES worlds(id), content_revision integer NOT NULL,
 record_id uuid NOT NULL, before_value jsonb, command jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS scene_content_operations (
 scene_world_id uuid NOT NULL REFERENCES worlds(id), key uuid NOT NULL, request_hash text NOT NULL, result jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scene_world_id,key)
);
CREATE TABLE IF NOT EXISTS world_operation_log (
 world_id uuid NOT NULL REFERENCES worlds(id), revision integer NOT NULL, targets jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(world_id,revision)
);
CREATE TABLE IF NOT EXISTS room_transfers (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), scene_world_id uuid NOT NULL REFERENCES worlds(id),
 kind text NOT NULL CHECK(kind IN ('import','export')), bundle jsonb NOT NULL, result jsonb,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day'
);
ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS book_version integer;
ALTER TABLE book_notes ADD COLUMN IF NOT EXISTS location_kind text NOT NULL DEFAULT 'legacy';
CREATE INDEX IF NOT EXISTS book_notes_page ON book_notes(book_id,created_at DESC,id DESC);

CREATE INDEX IF NOT EXISTS scene_content_history_page ON scene_content_revisions(scene_world_id,record_id,id DESC);
