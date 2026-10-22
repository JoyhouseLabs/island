-- Additive: published lessons and their existing sessions remain untouched.
CREATE TABLE IF NOT EXISTS training_plans (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  program_id text NOT NULL,
  program_version integer NOT NULL CHECK (program_version > 0),
  definition jsonb NOT NULL,
  preferences jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  paused boolean NOT NULL DEFAULT false,
  completed_tasks jsonb NOT NULL DEFAULT '[]',
  review_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, program_id, program_version)
);
CREATE TABLE IF NOT EXISTS training_attempts (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
  task_id text NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  mode text NOT NULL CHECK (mode IN ('baseline','practice','transfer','independent','review')),
  definition jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  answer jsonb NOT NULL DEFAULT '{"choices":{},"explanation":""}',
  hint jsonb,
  submission_id uuid UNIQUE,
  submission_payload jsonb,
  assessment jsonb,
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(plan_id, task_id, ordinal),
  CHECK ((submission_id IS NULL) = (submitted_at IS NULL)),
  CHECK ((assessment IS NULL) = (submitted_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS training_one_active_attempt ON training_attempts(plan_id) WHERE submitted_at IS NULL;
CREATE INDEX IF NOT EXISTS training_attempt_plan ON training_attempts(plan_id, created_at);
CREATE INDEX IF NOT EXISTS training_plan_owner ON training_plans(user_id, updated_at DESC);
