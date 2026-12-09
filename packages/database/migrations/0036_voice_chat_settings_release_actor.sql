-- A release can activate voice settings through the production operator without impersonating an admin.
ALTER TABLE voice_chat_settings_history ALTER COLUMN changed_by DROP NOT NULL;
