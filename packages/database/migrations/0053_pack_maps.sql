-- Backfill existing single-lesson installations without changing their versions,
-- personal bindings, learning sessions or archived bytes.
CREATE TABLE pack_release_lessons (
  release_id uuid NOT NULL,
  pack_id uuid NOT NULL,
  item_id text NOT NULL,
  item_version integer NOT NULL,
  hint text,
  PRIMARY KEY (release_id,item_id),
  UNIQUE (item_id,item_version),
  FOREIGN KEY (pack_id,release_id) REFERENCES pack_releases(pack_id,id),
  FOREIGN KEY (pack_id,item_id) REFERENCES pack_members(pack_id,item_id),
  FOREIGN KEY (item_id,item_version) REFERENCES content_versions(item_id,version)
);
INSERT INTO pack_release_lessons(release_id,pack_id,item_id,item_version,hint)
 SELECT id,pack_id,item_id,item_version,manifest->'hints'->0->>'fallback'
 FROM pack_releases WHERE item_id IS NOT NULL;

CREATE TABLE pack_release_places (
  release_id uuid NOT NULL REFERENCES pack_releases,
  place_id text NOT NULL,
  config jsonb NOT NULL,
  entry boolean NOT NULL,
  home_gate boolean NOT NULL,
  exits text[] NOT NULL,
  lessons text[] NOT NULL,
  PRIMARY KEY (release_id,place_id),
  CHECK (place_id=config->>'id')
);
CREATE UNIQUE INDEX pack_map_entry ON pack_release_places(release_id) WHERE entry;
ALTER TABLE learning_sessions ADD COLUMN pack_place_id text;
CREATE OR REPLACE VIEW enabled_pack_lessons AS
 SELECT b.user_id,l.item_id,l.item_version,r.pack_id,r.id AS release_id
 FROM pack_bindings b JOIN pack_releases r ON r.id=b.release_id
 JOIN pack_release_lessons l ON l.release_id=r.id
 WHERE b.active AND r.state IN ('published','retired');
