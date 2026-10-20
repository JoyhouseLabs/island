-- Shared reading: everyone's notes on a book are public to its readers,
-- and reading progress powers the "共读伙伴" strip.
CREATE TABLE IF NOT EXISTS book_notes (
  id uuid PRIMARY KEY,
  book_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  page integer NOT NULL CHECK (page > 0),
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS book_notes_book_idx ON book_notes(book_id, created_at DESC);
CREATE TABLE IF NOT EXISTS book_progress (
  user_id uuid NOT NULL REFERENCES users(id),
  book_id text NOT NULL,
  page integer NOT NULL CHECK (page > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, book_id)
);
