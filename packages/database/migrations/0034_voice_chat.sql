CREATE TABLE voice_chat_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  price integer NOT NULL DEFAULT 5 CHECK (price > 0),
  daily_limit integer NOT NULL DEFAULT 50 CHECK (daily_limit >= price AND daily_limit <= 100000000),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz,
  updated_by uuid REFERENCES users(id)
);
INSERT INTO voice_chat_settings DEFAULT VALUES;

CREATE TABLE voice_chat_settings_history (
  version integer PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid NOT NULL REFERENCES users(id),
  previous jsonb NOT NULL,
  next jsonb NOT NULL
);

ALTER TABLE sessions ADD COLUMN issued_at timestamptz;
ALTER TABLE sessions ALTER COLUMN issued_at SET DEFAULT clock_timestamp();

CREATE TABLE voice_chat_family (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  daily_limit integer CHECK (daily_limit BETWEEN 1 AND 100000000),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE voice_chat_turns (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  receipt uuid NOT NULL UNIQUE,
  request_hash text NOT NULL,
  source text NOT NULL CHECK (source IN ('npc', 'tutor')),
  price integer NOT NULL CHECK (price > 0),
  billing_day date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Shanghai')::date),
  state text NOT NULL CHECK (state IN ('processing', 'charged', 'text', 'failed', 'cancelled')),
  hold_until timestamptz NOT NULL DEFAULT (now() + interval '2 minutes'),
  input_text text,
  reply_text text,
  audio bytea,
  result_until timestamptz,
  message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX voice_chat_turns_budget ON voice_chat_turns(user_id, billing_day);
CREATE INDEX voice_chat_turns_holds ON voice_chat_turns(user_id, hold_until) WHERE state = 'processing';
CREATE INDEX voice_chat_turns_results ON voice_chat_turns(result_until) WHERE result_until IS NOT NULL;

ALTER TABLE credit_ledger DROP CONSTRAINT credit_ledger_kind_check;
ALTER TABLE credit_ledger ADD CONSTRAINT credit_ledger_kind_check CHECK (kind IN ('recharge', 'purchase', 'voice_chat'));
