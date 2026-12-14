-- Namespaced source identities. Never merge a local upload with a remote publisher.
ALTER TABLE course_packs DROP CONSTRAINT course_packs_source_check;
ALTER TABLE course_packs ADD CONSTRAINT course_packs_source_check
  CHECK (source='local-file' OR source ~ '^hub:[a-z0-9-]{2,40}$');
CREATE TABLE pack_catalogs (
  source text PRIMARY KEY,
  revision bigint NOT NULL CHECK(revision >= 0),
  catalog jsonb NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT now()
);
