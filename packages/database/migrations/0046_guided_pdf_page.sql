ALTER TABLE guided_positions
  ADD COLUMN pdf_page integer CHECK (pdf_page > 0),
  ADD COLUMN page_version integer;

ALTER TABLE guided_devices ADD COLUMN excerpt_page integer;
