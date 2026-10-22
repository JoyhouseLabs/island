-- Idempotency rows are kept only briefly (the service prunes to the newest
-- few). created_at is what that pruning orders by.
ALTER TABLE idempotency_records
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
