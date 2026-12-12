CREATE TABLE companion_focus (
  session_hash text NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  book_id text NOT NULL,
  card_code text,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (session_hash, book_id)
);
ALTER TABLE guided_voice_sessions ADD COLUMN focus_revision integer NOT NULL DEFAULT 0;
