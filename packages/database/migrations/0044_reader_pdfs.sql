-- A separately approved reader copy. Later edits to a console original do not change it.
CREATE TABLE IF NOT EXISTS book_reader_pdfs (
  book_id text PRIMARY KEY REFERENCES content_items(id) ON DELETE CASCADE,
  sha256 text NOT NULL,
  pdf bytea NOT NULL
);

INSERT INTO book_reader_pdfs (book_id, sha256, pdf)
SELECT book_id, sha256, pdf FROM book_editor_sources
WHERE book_id = 'naval-reading'
  AND sha256 = '5a5c7c608ec1fbb876ca803035d5268c916b4acd5c969eb6bf4a7d81b7f7727e'
  AND encode(sha256(pdf), 'hex') = sha256
ON CONFLICT (book_id) DO NOTHING;
