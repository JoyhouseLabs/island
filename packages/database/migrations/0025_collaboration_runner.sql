-- Human-led discussions. Speaker keys remain legacy character references, NOT NFT instance IDs.
CREATE TABLE collaboration_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  world_id uuid REFERENCES worlds(id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collaboration_rooms_owner ON collaboration_rooms(owner_id, created_at DESC);
CREATE TABLE runner_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  connection_id uuid,
  last_seen_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX runner_devices_owner ON runner_devices(owner_id);
-- Usage survives discussion deletion so deleting history cannot reset spend limits.
CREATE TABLE collaboration_usage (
  owner_id uuid NOT NULL REFERENCES users(id),
  day date NOT NULL DEFAULT current_date,
  turns integer NOT NULL DEFAULT 0,
  PRIMARY KEY(owner_id, day)
);
CREATE TABLE collaboration_tasks (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES collaboration_rooms(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id),
  speaker_key text NOT NULL,
  resident_name text NOT NULL,
  instruction text NOT NULL,
  prompt text NOT NULL,
  model text,
  runner_id uuid REFERENCES runner_devices(id),
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','review','accepted','rejected','cancelled','unknown','failed')),
  output text NOT NULL DEFAULT '',
  lease_id uuid,
  connection_id uuid,
  lease_until timestamptz,
  deadline timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collaboration_tasks_owner ON collaboration_tasks(owner_id, created_at DESC);
CREATE INDEX collaboration_tasks_queue ON collaboration_tasks(runner_id, created_at) WHERE status='queued';
CREATE UNIQUE INDEX collaboration_room_active ON collaboration_tasks(room_id) WHERE status IN ('queued','running','review');
CREATE UNIQUE INDEX collaboration_runner_active ON collaboration_tasks(runner_id) WHERE status='running';
