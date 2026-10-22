-- Each revision records the operations that produced it. The snapshot
-- column stays the checkpoint those operations were applied to.
ALTER TABLE world_revisions
  ADD COLUMN IF NOT EXISTS operations jsonb;
