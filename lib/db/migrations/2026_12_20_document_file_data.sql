-- Migration: store uploaded document file bytes in Neon (bytea)
--
-- Adds a `file_data` column to `user_documents` so uploaded files are
-- persisted in PostgreSQL instead of only on local disk. This survives
-- Render redeploys (local `uploads/` does not).
--
-- Existing rows keep their `storage_path` (disk) and are backfilled with
-- fileData on next access if needed. New uploads write bytes here.

ALTER TABLE IF EXISTS public.user_documents
  ADD COLUMN IF NOT EXISTS file_data text;

CREATE INDEX IF NOT EXISTS user_documents_file_data_not_null_idx
  ON public.user_documents (id)
  WHERE file_data IS NOT NULL;
