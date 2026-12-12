-- NULL identifies an existing Android request. A glasses reservation can only be
-- started by the paired device that made it, at the same reading revision.
ALTER TABLE guided_voice_sessions
  ADD COLUMN IF NOT EXISTS glasses_device text,
  ADD COLUMN IF NOT EXISTS reading_revision integer;
