-- New generation requests are account-owned; no historical unowned gateway tasks are imported.
CREATE TABLE IF NOT EXISTS studio_tasks (
  task_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('image','video')),
  prompt text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(kind,task_id)
);
CREATE INDEX IF NOT EXISTS studio_tasks_owner_idx ON studio_tasks(user_id,created_at DESC);
