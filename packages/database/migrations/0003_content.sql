-- Content platform v1: admin-managed books/animals with immutable published
-- versions, uploaded asset objects, and NPC conversation memory (phase 2).
ALTER TABLE users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'user';

CREATE TABLE IF NOT EXISTS content_items (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('book', 'animal')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'retired')),
  latest_version integer NOT NULL DEFAULT 0,
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Published snapshots are immutable; drafts live on content_items.definition.
CREATE TABLE IF NOT EXISTS content_versions (
  item_id text NOT NULL REFERENCES content_items(id),
  version integer NOT NULL CHECK (version > 0),
  definition jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, version)
);

CREATE TABLE IF NOT EXISTS asset_objects (
  id uuid PRIMARY KEY,
  sha256 text NOT NULL UNIQUE,
  mime text NOT NULL,
  bytes integer NOT NULL CHECK (bytes >= 0),
  storage_path text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('model', 'audio', 'image')),
  filename text NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);

-- Per-account NPC memory: a rolling summary plus recent turns, so different
-- accounts hear different conversations with the same island character.
CREATE TABLE IF NOT EXISTS npc_memories (
  user_id uuid NOT NULL REFERENCES users(id),
  speaker_id text NOT NULL,
  summary text NOT NULL DEFAULT '',
  facts jsonb NOT NULL DEFAULT '[]'::jsonb,
  seed integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, speaker_id)
);

CREATE TABLE IF NOT EXISTS npc_messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  speaker_id text NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS npc_messages_thread_idx
  ON npc_messages(user_id, speaker_id, created_at DESC);
