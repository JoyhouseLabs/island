-- New-world journals are independent of legacy world explorations and financial records.
CREATE TABLE IF NOT EXISTS physics_explorations (
  world_id uuid PRIMARY KEY REFERENCES physics_worlds(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  state jsonb CHECK (state IS NULL OR (jsonb_typeof(state)='object' AND state->>'generatorVersion'='2')),
  mutation_id uuid,
  request_hash text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
