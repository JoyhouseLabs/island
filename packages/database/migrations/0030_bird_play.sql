-- Catching the two wild birds. The server decides every catch and keeps the
-- island's balls, catches and log of throws here. Stars and Credits are not
-- involved: balls cannot be bought.
CREATE TABLE bird_play (
  world_id uuid PRIMARY KEY REFERENCES worlds(id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Durable receipts: a request that arrives again (lost reply, retry) replays
-- its result instead of throwing another ball. `outcome` keeps what the server
-- rolled, so a catch can be checked afterwards.
CREATE TABLE bird_actions (
  world_id uuid NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  action_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  request_hash text NOT NULL,
  revision integer NOT NULL,
  message text NOT NULL,
  outcome jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (world_id, action_id)
);
