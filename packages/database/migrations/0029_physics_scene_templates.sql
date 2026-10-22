-- Pre-release physics layouts without a versioned scene identity are intentionally reset.
-- Cascading deletion removes only their scenes/checkpoints/edit receipts/import backups.
-- Purchased furniture returns to inventory via ON DELETE SET NULL. Accounts, balances,
-- payment/order history, learning, authored creations and texts are retained.
DELETE FROM physics_worlds WHERE id IN (
  SELECT world_id FROM physics_scenes WHERE NOT (layout ? 'template')
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='physics_scene_template_identity') THEN
    ALTER TABLE physics_scenes ADD CONSTRAINT physics_scene_template_identity CHECK (COALESCE(
      layout ? 'template' AND jsonb_typeof(layout->'template')='object'
      AND jsonb_typeof(layout->'template'->'id')='string'
      AND jsonb_typeof(layout->'template'->'version')='number'
    ,false));
  END IF;
END $$;
