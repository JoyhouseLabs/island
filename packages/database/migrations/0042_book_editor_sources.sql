-- Private console originals are independent of public book editions.
CREATE TABLE IF NOT EXISTS book_editor_sources (
  book_id text PRIMARY KEY REFERENCES content_items(id) ON DELETE CASCADE,
  filename text NOT NULL,
  sha256 text NOT NULL,
  pdf bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
