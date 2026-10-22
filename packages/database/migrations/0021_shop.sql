-- Credit is server-owned; local inventory imports never touch these tables.
CREATE TABLE IF NOT EXISTS credit_wallets (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  credits integer NOT NULL DEFAULT 0 CHECK (credits BETWEEN 0 AND 100000000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shop_furniture (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  item_id text NOT NULL,
  world_id uuid REFERENCES worlds(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_furniture_owner ON shop_furniture(user_id);
CREATE INDEX IF NOT EXISTS shop_furniture_world ON shop_furniture(world_id);
CREATE TABLE IF NOT EXISTS credit_purchases (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  key uuid NOT NULL,
  item_id text NOT NULL,
  item_name text NOT NULL,
  instance_id uuid NOT NULL REFERENCES shop_furniture(id),
  price integer NOT NULL CHECK (price > 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, key)
);
CREATE TABLE IF NOT EXISTS credit_recharges (
  id varchar(32) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  key uuid NOT NULL,
  pack_id text NOT NULL,
  credits integer NOT NULL CHECK (credits > 0),
  amount_fen integer NOT NULL CHECK (amount_fen > 0),
  channel text NOT NULL CHECK (channel IN ('native','h5')),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','CLOSED')),
  appid text NOT NULL,
  mchid text NOT NULL,
  client_ip text NOT NULL,
  pay_url text,
  pay_url_expires_at timestamptz,
  api_version text NOT NULL DEFAULT 'v3' CHECK (api_version IN ('v2','v3')),
  transaction_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  last_checked_at timestamptz,
  UNIQUE(user_id, key)
);
CREATE INDEX IF NOT EXISTS credit_recharges_owner ON credit_recharges(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS credit_ledger (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('recharge','purchase')),
  reference text NOT NULL,
  delta integer NOT NULL CHECK (delta <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(kind, reference)
);
CREATE INDEX IF NOT EXISTS credit_ledger_owner ON credit_ledger(user_id,created_at DESC,id);
CREATE TABLE IF NOT EXISTS wechat_payment_events (
  id text PRIMARY KEY,
  recharge_id varchar(32) NOT NULL REFERENCES credit_recharges(id),
  transaction_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE credit_recharges ADD COLUMN IF NOT EXISTS pay_url_expires_at timestamptz;
ALTER TABLE credit_recharges ADD COLUMN IF NOT EXISTS api_version text NOT NULL DEFAULT 'v3';
