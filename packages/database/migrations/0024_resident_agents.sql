-- Independent resident config, viewer/owner/character memory and bounded runs.
-- Additive: existing npc_memories/messages remain readable by older API versions.
CREATE TABLE agent_configs (
  speaker_key text PRIMARY KEY,
  config jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_skills (
  id text PRIMARY KEY,
  config jsonb NOT NULL,
  tool_schema jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE agent_threads (
  user_id uuid NOT NULL REFERENCES users(id),
  owner_id uuid NOT NULL REFERENCES users(id),
  speaker_key text NOT NULL,
  epoch integer NOT NULL DEFAULT 0,
  summary text NOT NULL DEFAULT '',
  summarized_through bigint NOT NULL DEFAULT 0,
  lease_until timestamptz NOT NULL DEFAULT '-infinity',
  lease_id uuid,
  last_decision_at timestamptz NOT NULL DEFAULT '-infinity',
  PRIMARY KEY (user_id, owner_id, speaker_key)
);
CREATE TABLE agent_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  speaker_key text NOT NULL,
  role text NOT NULL CHECK (role IN ('user','assistant','event')),
  content text NOT NULL CHECK (length(content)<=4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,owner_id,speaker_key) REFERENCES agent_threads ON DELETE CASCADE
);
CREATE INDEX agent_events_thread_idx ON agent_events(user_id,owner_id,speaker_key,id DESC);
CREATE TABLE agent_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  speaker_key text NOT NULL,
  content text NOT NULL CHECK (length(content)<=600),
  source text NOT NULL CHECK (source IN ('user','agent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,owner_id,speaker_key) REFERENCES agent_threads ON DELETE CASCADE
);
CREATE INDEX agent_facts_thread_idx ON agent_facts(user_id,owner_id,speaker_key,created_at DESC);
CREATE TABLE agent_runs (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  speaker_key text NOT NULL,
  intent text NOT NULL DEFAULT '',
  skill text,
  status text NOT NULL CHECK (status IN ('running','completed','failed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id,owner_id,speaker_key) REFERENCES agent_threads ON DELETE CASCADE
);
CREATE INDEX agent_runs_budget_idx ON agent_runs(user_id,created_at DESC);
