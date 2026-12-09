ALTER TABLE voice_chat_settings ALTER COLUMN daily_limit SET DEFAULT 100;

-- Upgrade only the original seed. Settings saved by an administrator keep their value.
UPDATE voice_chat_settings
SET daily_limit = 100, version = version + 1
WHERE singleton AND version = 1 AND daily_limit = 50 AND price = 5
  AND NOT enabled AND updated_at IS NULL AND updated_by IS NULL;
