-- Account action receipts stay durable across offline retries and other devices.
-- Existing receipts retain their results; only newly recorded actions have a fingerprint.
ALTER TABLE inventory_ops ADD COLUMN request_hash text;
ALTER TABLE inventory_ops ADD CONSTRAINT inventory_ops_request_hash CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$');
