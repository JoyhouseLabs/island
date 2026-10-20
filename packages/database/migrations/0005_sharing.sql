-- Island sharing: owners can expose their island read-only through a
-- secret link. share_token is NULL while private; every switch to 'link'
-- mints a fresh token, so turning sharing off kills old links at once.
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS sharing text NOT NULL DEFAULT 'private';
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS share_token text;
ALTER TABLE worlds DROP CONSTRAINT IF EXISTS worlds_sharing_check;
ALTER TABLE worlds ADD CONSTRAINT worlds_sharing_check CHECK (sharing IN ('private','link'));
CREATE UNIQUE INDEX IF NOT EXISTS worlds_share_token_key ON worlds(share_token) WHERE share_token IS NOT NULL;
