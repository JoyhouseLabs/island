-- Island configuration belongs to the owner, not the whole platform.
-- Publishing a book, animal or place only adds a definition. It appears on
-- an island after a row here pins that definition's version to the owner.
-- Existing islands keep what they could already see: one copy of every
-- currently published item. Later publishes are installed per person.
CREATE TABLE IF NOT EXISTS island_installs (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id text NOT NULL REFERENCES content_items(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  installed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);

INSERT INTO island_installs (user_id, item_id, version)
SELECT u.id, i.id, i.latest_version
FROM users u
CROSS JOIN content_items i
WHERE i.status = 'published' AND i.latest_version > 0
ON CONFLICT DO NOTHING;
