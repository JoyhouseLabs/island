-- Source pages come exclusively from an indexed, released reader PDF.
CREATE TABLE guided_pdf_pages (
  pdf_sha text NOT NULL,
  page integer NOT NULL CHECK (page > 0),
  page_count integer NOT NULL CHECK (page_count >= page),
  body text NOT NULL,
  explanation text,
  question text,
  retry_after timestamptz,
  PRIMARY KEY (pdf_sha, page)
);
