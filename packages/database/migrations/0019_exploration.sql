-- Independent exploration progress; does not widen editable-world coordinates.
CREATE TABLE IF NOT EXISTS world_explorations (
  world_id uuid PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  state jsonb,
  mutation_id uuid,
  request_hash text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
