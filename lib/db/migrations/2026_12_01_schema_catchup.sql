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

-- 9. Align existing vector columns with EMBEDDING_DIMENSIONS (1536).
--    A table created when the app used 768-dim embeddings rejects every
--    1536-dim insert with "expected 768 dimensions, not 1536", and the vector
--    search swallows that error as "no matches". Each ALTER is isolated so a
--    populated legacy column cannot roll back the rest of the catch-up.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = to_regclass('public.document_chunks')
      AND attname = 'embedding'
      AND format_type(atttypid, atttypmod) <> 'vector(1536)'
  ) THEN
    BEGIN
      ALTER TABLE public.document_chunks
        ALTER COLUMN embedding TYPE vector(1536);
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'document_chunks.embedding left unchanged: %', SQLERRM;
    END;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.embedding_cache') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM pg_attribute
       WHERE attrelid = to_regclass('public.embedding_cache')
         AND attname = 'embedding'
         AND format_type(atttypid, atttypmod) <> 'vector(1536)'
     ) THEN
    BEGIN
      ALTER TABLE public.embedding_cache
        ALTER COLUMN embedding TYPE vector(1536);
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'embedding_cache.embedding left unchanged: %', SQLERRM;
    END;
  END IF;
END $$;

-- 10. Restore column defaults the Drizzle insert relies on.
--     The chunk insert emits `DEFAULT` for id/created_at/word_count/metadata/
--     tags. A table created by an older hand-written migration can have the
--     columns but not their defaults, so every insert fails with a NOT NULL
--     violation even though the column list looks complete.
DO $$
BEGIN
  IF to_regclass('public.document_chunks') IS NOT NULL THEN
    BEGIN
      ALTER TABLE public.document_chunks ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE public.document_chunks ALTER COLUMN word_count SET DEFAULT 0;
      ALTER TABLE public.document_chunks ALTER COLUMN metadata SET DEFAULT '{}'::jsonb;
      ALTER TABLE public.document_chunks ALTER COLUMN tags SET DEFAULT '[]'::jsonb;
      ALTER TABLE public.document_chunks ALTER COLUMN created_at SET DEFAULT now();
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'document_chunks defaults left unchanged: %', SQLERRM;
    END;
  END IF;

  IF to_regclass('public.medical_documents') IS NOT NULL THEN
    BEGIN
      ALTER TABLE public.medical_documents ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE public.medical_documents ALTER COLUMN category SET DEFAULT 'general';
      ALTER TABLE public.medical_documents ALTER COLUMN document_type SET DEFAULT 'text';
      ALTER TABLE public.medical_documents ALTER COLUMN language SET DEFAULT 'en';
      ALTER TABLE public.medical_documents ALTER COLUMN tags SET DEFAULT '[]'::jsonb;
      ALTER TABLE public.medical_documents ALTER COLUMN metadata SET DEFAULT '{}'::jsonb;
      ALTER TABLE public.medical_documents ALTER COLUMN chunk_count SET DEFAULT 0;
      ALTER TABLE public.medical_documents ALTER COLUMN is_indexed SET DEFAULT false;
      ALTER TABLE public.medical_documents ALTER COLUMN is_archived SET DEFAULT false;
      ALTER TABLE public.medical_documents ALTER COLUMN created_at SET DEFAULT now();
      ALTER TABLE public.medical_documents ALTER COLUMN updated_at SET DEFAULT now();
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'medical_documents defaults left unchanged: %', SQLERRM;
    END;
  END IF;

  IF to_regclass('public.embedding_cache') IS NOT NULL THEN
    BEGIN
      ALTER TABLE public.embedding_cache ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE public.embedding_cache ALTER COLUMN created_at SET DEFAULT now();
    EXCEPTION WHEN others THEN
      RAISE NOTICE 'embedding_cache defaults left unchanged: %', SQLERRM;
    END;
  END IF;
END $$;

-- 11. Repair knowledge-base foreign keys re-pointed by the user_documents
--     rename. `ALTER TABLE medical_documents RENAME TO user_documents` moved
--     every inbound FK with it, so document_chunks.document_id (and
--     citation_records.document_id) still reference the upload table. A chunk
--     insert for the knowledge base then fails with SQLSTATE 23503, which
--     surfaced as the opaque `chunk_persist_failed` and left every document
--     with zero chunks.
--
--     Each step is guarded so a partial repair cannot abort the rest of the
--     migration, and constraints are added NOT VALID then validated separately
--     (new rows are enforced immediately; legacy orphans only block validation).
DO $$
DECLARE
  pair record;
  con_name text;
  attnum smallint;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('document_chunks',  'document_id', 'medical_documents', 'CASCADE'),
      ('citation_records', 'document_id', 'medical_documents', 'CASCADE'),
      ('document_chunks',  'source_id',   'knowledge_sources', 'SET NULL'),
      ('citation_records', 'source_id',   'knowledge_sources', 'SET NULL')
    ) AS t(child, column_name, parent, on_delete)
  LOOP
    IF to_regclass('public.' || pair.child) IS NULL
       OR to_regclass('public.' || pair.parent) IS NULL THEN
      CONTINUE;
    END IF;

    SELECT a.attnum INTO attnum
    FROM pg_attribute a
    WHERE a.attrelid = to_regclass('public.' || pair.child)
      AND a.attname = pair.column_name
      AND a.attnum > 0
      AND NOT a.attisdropped;
    IF attnum IS NULL THEN
      CONTINUE;
    END IF;

    -- Drop any FK on this column that points at the wrong parent table.
    FOR con_name IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = to_regclass('public.' || pair.child)
        AND con.contype = 'f'
        AND con.conkey = ARRAY[attnum]
        AND con.confrelid <> to_regclass('public.' || pair.parent)
    LOOP
      BEGIN
        EXECUTE format(
          'ALTER TABLE public.%I DROP CONSTRAINT %I',
          pair.child, con_name
        );
      EXCEPTION WHEN others THEN
        RAISE NOTICE 'FK % on %.% not dropped: %',
          con_name, pair.child, pair.column_name, SQLERRM;
      END;
    END LOOP;

    SELECT con.conname INTO con_name
    FROM pg_constraint con
    WHERE con.conrelid = to_regclass('public.' || pair.child)
      AND con.contype = 'f'
      AND con.confrelid = to_regclass('public.' || pair.parent)
      AND con.conkey = ARRAY[attnum]
    LIMIT 1;

    IF con_name IS NULL THEN
      con_name := pair.child || '_' || pair.column_name || '_fkey';
      BEGIN
        EXECUTE format(
          'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE %s NOT VALID',
          pair.child, con_name, pair.column_name, pair.parent, pair.on_delete
        );
      EXCEPTION WHEN others THEN
        RAISE NOTICE 'FK %.% not added: %',
          pair.child, pair.column_name, SQLERRM;
        con_name := NULL;
      END;
    END IF;

    IF con_name IS NOT NULL THEN
      BEGIN
        EXECUTE format(
          'ALTER TABLE public.%I VALIDATE CONSTRAINT %I',
          pair.child, con_name
        );
      EXCEPTION WHEN others THEN
        RAISE NOTICE 'FK % on %.% left NOT VALID: %',
          con_name, pair.child, pair.column_name, SQLERRM;
      END;
    END IF;
  END LOOP;
END $$;

-- 12. RAG provenance and governance: exact chunk offsets, per-branch ranks,
--     abstention outcome, and source-status gating. Existing rows default to
--     `synthetic` so a re-index of pre-governance documents keeps working.
ALTER TABLE IF EXISTS medical_documents
  ADD COLUMN IF NOT EXISTS source_status text NOT NULL DEFAULT 'synthetic';

ALTER TABLE IF EXISTS document_chunks
  ADD COLUMN IF NOT EXISTS start_offset integer,
  ADD COLUMN IF NOT EXISTS end_offset integer;

ALTER TABLE IF EXISTS retrieval_logs
  ADD COLUMN IF NOT EXISTS retrieval_outcome text DEFAULT 'unknown';

ALTER TABLE IF EXISTS citation_records
  ADD COLUMN IF NOT EXISTS semantic_rank integer,
  ADD COLUMN IF NOT EXISTS keyword_rank integer,
  ADD COLUMN IF NOT EXISTS hybrid_rank integer,
  ADD COLUMN IF NOT EXISTS start_offset integer,
  ADD COLUMN IF NOT EXISTS end_offset integer;

-- 13. Product feedback and pseudonymous usage counting (infra-only).
--     `answer_feedback` stores one vote per user per message.
--     `usage_daily` stores only salted hashes of client-generated IDs.

CREATE TABLE IF NOT EXISTS answer_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,
  conversation_id uuid NOT NULL,
  message_id text NOT NULL,
  rating varchar(16) NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS answer_feedback_user_message_idx
  ON answer_feedback (user_id, message_id);
CREATE INDEX IF NOT EXISTS answer_feedback_conversation_idx
  ON answer_feedback (conversation_id);
CREATE INDEX IF NOT EXISTS answer_feedback_created_idx
  ON answer_feedback (created_at);

CREATE TABLE IF NOT EXISTS usage_daily (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL,
  visitor_hash text NOT NULL,
  session_hash text NOT NULL,
  requests integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS usage_daily_day_visitor_session_idx
  ON usage_daily (day, visitor_hash, session_hash);
CREATE INDEX IF NOT EXISTS usage_daily_day_idx
  ON usage_daily (day);
