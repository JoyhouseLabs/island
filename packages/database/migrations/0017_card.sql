-- Knowledge cards v1: the cognitive layer of the interaction model joins
-- the content kinds (forage things and species get field-note cards).
ALTER TABLE content_items DROP CONSTRAINT content_items_kind_check;
ALTER TABLE content_items ADD CONSTRAINT content_items_kind_check
  CHECK (kind IN ('book', 'animal', 'place', 'card'));
