-- Keep immutable version names, content hashes and receipts even when
-- an administrator discards the bytes of a never-published draft.
ALTER TABLE pack_releases ALTER COLUMN archive DROP NOT NULL;
ALTER TABLE pack_releases ADD CONSTRAINT pack_archive_required CHECK (archive IS NOT NULL OR state='pending');
CREATE INDEX pack_binding_version ON pack_bindings(release_id);
