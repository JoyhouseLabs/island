-- Co-play: owners sharing a link can also let visitors plant. The flag is
-- meaningless while sharing is 'private' (enforced in the service layer).
ALTER TABLE worlds ADD COLUMN IF NOT EXISTS share_plant boolean NOT NULL DEFAULT false;
