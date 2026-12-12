-- Transcripts in transit. Revoking the paired device removes its pending transfers.
CREATE UNLOGGED TABLE guided_dictations (
  device_hash text NOT NULL REFERENCES guided_devices(token_hash) ON DELETE CASCADE,
  id uuid NOT NULL,
  version integer NOT NULL,
  passage_id text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  PRIMARY KEY (device_hash, id)
);
CREATE INDEX guided_dictations_expiry ON guided_dictations(expires_at);
