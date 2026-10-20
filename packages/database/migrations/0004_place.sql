-- Scene packs v1: admin-configured visitable places join the content kinds.
ALTER TABLE content_items DROP CONSTRAINT content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('book', 'animal', 'place'));
