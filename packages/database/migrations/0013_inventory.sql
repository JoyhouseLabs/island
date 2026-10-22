-- One growth journal and one backpack per person. The journal remembers
-- tasks; the backpack is the stack of items the journal owns.
CREATE TABLE IF NOT EXISTS growth_journals (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  stars integer NOT NULL DEFAULT 0 CHECK (stars >= 0 AND stars <= 100000),
  counts jsonb NOT NULL DEFAULT '{}',
  done jsonb NOT NULL DEFAULT '{}',
  deeds jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_items (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id text NOT NULL CHECK (char_length(item_id) BETWEEN 1 AND 80),
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 9999),
  PRIMARY KEY (user_id, item_id)
);

CREATE TABLE IF NOT EXISTS inventory_ops (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key uuid NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
