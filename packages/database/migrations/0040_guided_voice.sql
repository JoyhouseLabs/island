-- No audio, transcripts, client tokens or provider secrets are stored here.
CREATE TABLE guided_voice_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  session_hash text NOT NULL,
  book_id text NOT NULL,
  passage_id text NOT NULL,
  edition integer NOT NULL,
  status text NOT NULL CHECK (status IN ('requested','starting','active','closing','ended')),
  agent_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX guided_voice_one_per_reader ON guided_voice_sessions(user_id) WHERE status <> 'ended';
CREATE INDEX guided_voice_cleanup ON guided_voice_sessions(expires_at) WHERE status <> 'ended';
CREATE INDEX guided_voice_starts ON guided_voice_sessions(user_id,started_at);
