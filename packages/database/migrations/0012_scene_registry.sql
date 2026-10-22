-- Scene ids live in the open scene registry. The API rejects anything
-- that is not a room, so the database no longer keeps a second copy of the list.
ALTER TABLE world_scenes DROP CONSTRAINT IF EXISTS world_scenes_scene_key_check;
