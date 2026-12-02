-- Migration: schema catch-up (idempotent)
--
-- Purpose
-- -------
-- Bring a database created before the multimodal/attachment work up to the
-- current Drizzle schema without touching existing rows.
--
-- Symptom this fixes:
--   error: column "kind" of relation "chat_attachments" does not exist
--   (POST /api/images/upload -> 500 "Attachment upload failed")
--
-- Safe to run multiple times. Adds columns/tables/indexes only.
-- After running this, `pnpm --filter @workspace/db run push` should report no
-- further changes.

-- 1. Message attachments (multimodal chat metadata)
ALTER TABLE IF EXISTS messages
  ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 2. Chat attachment table (created here if a very old DB predates it)
CREATE TABLE IF NOT EXISTS chat_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  message_id uuid REFERENCES messages(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations(id) ON DELETE CASCADE,
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  name text NOT NULL,
  size integer,
  width integer,
  height integer,
  created_at timestamp NOT NULL DEFAULT now()
);

-- 3. PDF/document columns added after the original image-only table
ALTER TABLE IF EXISTS chat_attachments
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'image',
  ADD COLUMN IF NOT EXISTS page_count integer,
  ADD COLUMN IF NOT EXISTS extraction_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS extraction_error text,
  ADD COLUMN IF NOT EXISTS sha256 text;

CREATE INDEX IF NOT EXISTS chat_attachments_user_id_idx
  ON chat_attachments (user_id);
CREATE INDEX IF NOT EXISTS chat_attachments_message_id_idx
  ON chat_attachments (message_id);
CREATE INDEX IF NOT EXISTS chat_attachments_conversation_id_idx
  ON chat_attachments (conversation_id);

-- 4. Per-page PDF text for citation/provenance
CREATE TABLE IF NOT EXISTS chat_attachment_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attachment_id uuid NOT NULL REFERENCES chat_attachments(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  text text NOT NULL,
  char_count integer DEFAULT 0,
  extraction_method text NOT NULL DEFAULT 'pdf_text',
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_attachment_pages_attachment_id_idx
  ON chat_attachment_pages (attachment_id);

-- 5. Split user uploads out of the knowledge-base `medical_documents` table.
--    Renaming preserves every row and index. Skipped when already applied.
DO $$
BEGIN
  IF to_regclass('public.user_documents') IS NULL
     AND to_regclass('public.medical_documents') IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'medical_documents'
         AND column_name = 'user_id'
     )
     AND NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'medical_documents'
         AND column_name = 'source_id'
     )
  THEN
    ALTER TABLE public.medical_documents RENAME TO user_documents;
  END IF;
END $$;

-- 6. Consultation analytics metadata
ALTER TABLE IF EXISTS consultation_analytics
  ADD COLUMN IF NOT EXISTS validation_outcome text,
  ADD COLUMN IF NOT EXISTS retrieval_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 7. Resolved conditions (Dashboard "Solved" button)
CREATE TABLE IF NOT EXISTS resolved_conditions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  condition_name text NOT NULL,
  resolved_at timestamp NOT NULL DEFAULT now(),
  notes text,
  is_archived boolean DEFAULT false,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS resolved_conditions_user_id_idx
  ON resolved_conditions (user_id);

-- 8. Knowledge-base RAG tables (retrieval + citations)
--    A database created before the RAG pipeline can be missing columns that
--    the Drizzle schema now inserts, which makes every chunk insert fail with
--    "column ... does not exist". Add them idempotently.
CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE IF EXISTS document_chunks
  ADD COLUMN IF NOT EXISTS source_id uuid,
  ADD COLUMN IF NOT EXISTS content_preview text,
  ADD COLUMN IF NOT EXISTS section text,
  ADD COLUMN IF NOT EXISTS subsection text,
  ADD COLUMN IF NOT EXISTS heading text,
  ADD COLUMN IF NOT EXISTS word_count integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS page_number integer,
  ADD COLUMN IF NOT EXISTS embedding vector(1536),
  ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS tags jsonb DEFAULT '[]'::jsonb;

ALTER TABLE IF EXISTS medical_documents
  ADD COLUMN IF NOT EXISTS source_id uuid,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS category text DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS document_type text DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS url text,
  ADD COLUMN IF NOT EXISTS publication_date timestamp,
  ADD COLUMN IF NOT EXISTS version text,
  ADD COLUMN IF NOT EXISTS author text,
  ADD COLUMN IF NOT EXISTS language text DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS tags jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS metadata jsonb DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS raw_content text,
  ADD COLUMN IF NOT EXISTS chunk_count integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_indexed boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_archived boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS checksum text;

CREATE INDEX IF NOT EXISTS idx_document_chunks_document_id
  ON document_chunks (document_id);
CREATE INDEX IF NOT EXISTS idx_document_chunks_fts
  ON document_chunks USING GIN (to_tsvector('english', content));
