-- PDF books: asset objects may now carry the 'pdf' kind.
ALTER TABLE asset_objects DROP CONSTRAINT IF EXISTS asset_objects_kind_check;
ALTER TABLE asset_objects ADD CONSTRAINT asset_objects_kind_check CHECK (
  kind IN ('model', 'audio', 'image', 'pdf')
);
