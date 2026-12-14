-- Imported lessons use existing immutable versions and learning sessions. No legacy
-- list, editor or per-island install treats this kind as a standalone course.
ALTER TABLE content_items DROP CONSTRAINT content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('book','animal','place','card','lesson','adult-practice','pack-lesson'));

CREATE TABLE course_packs (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source = 'local-file'),
  name text NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  UNIQUE(source,name)
);
CREATE TABLE pack_members (
  pack_id uuid NOT NULL REFERENCES course_packs,
  local_id text NOT NULL,
  item_id text NOT NULL UNIQUE REFERENCES content_items,
  PRIMARY KEY(pack_id, local_id),
  UNIQUE(pack_id,item_id)
);
CREATE TABLE pack_releases (
  id uuid PRIMARY KEY,
  pack_id uuid NOT NULL REFERENCES course_packs,
  version text NOT NULL,
  manifest jsonb NOT NULL,
  sha256 text NOT NULL,
  archive bytea NOT NULL CHECK (octet_length(archive) BETWEEN 1 AND 8388608),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','published','retired','disabled')),
  item_id text,
  item_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(pack_id, version),
  UNIQUE(pack_id, id),
  FOREIGN KEY (pack_id, item_id) REFERENCES pack_members(pack_id,item_id),
  FOREIGN KEY (item_id,item_version) REFERENCES content_versions(item_id,version),
  CHECK ((state='pending' AND item_id IS NULL AND item_version IS NULL)
      OR (state<>'pending' AND item_id IS NOT NULL AND item_version IS NOT NULL))
);
CREATE UNIQUE INDEX pack_recommendation ON pack_releases(pack_id) WHERE state='published';
CREATE TABLE pack_bindings (
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  pack_id uuid NOT NULL REFERENCES course_packs,
  release_id uuid NOT NULL,
  active boolean NOT NULL,
  revision integer NOT NULL,
  PRIMARY KEY(user_id, pack_id),
  FOREIGN KEY(pack_id,release_id) REFERENCES pack_releases(pack_id,id)
);
CREATE TABLE pack_events (
  actor uuid NOT NULL REFERENCES users,
  operation uuid NOT NULL,
  pack_id uuid NOT NULL REFERENCES course_packs,
  release_id uuid NOT NULL,
  action text NOT NULL,
  before_state jsonb NOT NULL,
  receipt jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor,operation),
  FOREIGN KEY(pack_id,release_id) REFERENCES pack_releases(pack_id,id)
);
CREATE VIEW enabled_pack_lessons AS
 SELECT b.user_id,r.item_id,r.item_version,r.pack_id,r.id AS release_id
 FROM pack_bindings b JOIN pack_releases r ON r.id=b.release_id
 WHERE b.active AND r.state IN ('published','retired');
