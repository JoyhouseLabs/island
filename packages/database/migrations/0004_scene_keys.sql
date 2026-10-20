-- The scene-key check in 0002 only knew 'garden'; the island has since
-- opened every room in subSceneIds (packages/contracts). Keep the list in
-- sync there. Drop-then-add keeps this file idempotent when tests re-run
-- migrations directly against a persistent test database.
ALTER TABLE world_scenes DROP CONSTRAINT IF EXISTS world_scenes_scene_key_check;
ALTER TABLE world_scenes ADD CONSTRAINT world_scenes_scene_key_check CHECK (
  scene_key IN (
    'garden', 'home', 'meadow', 'forest', 'library', 'pond',
    'lab', 'nursery', 'mountain', 'starlight', 'beach'
  )
);
