-- The pre-release v1 yard is replaced by the shared render/collision terrain template.
-- Remove only obsolete yard scenes; the world and other scenes remain. Scene cascades
-- remove checkpoints/leases/receipts/backups; owned furniture returns to inventory.
-- Accounts, payments, Credit, learning, authored definitions and texts are unaffected.
DELETE FROM physics_scenes
WHERE scene_key = 'building-yard'
  AND layout->'template'->>'id' = 'core:building-yard'
  AND layout->'template'->>'version' = '1';
