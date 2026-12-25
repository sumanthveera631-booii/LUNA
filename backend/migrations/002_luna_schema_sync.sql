-- ============================================================================
-- LUNA Unified Idempotent Schema Sync Migration (Part A)
-- Safe to rerun multiple times. Contains ZERO DROP or TRUNCATE statements.
-- Verified against live public schema inspection before creation.
-- Run this script once in the Supabase SQL Editor.
-- ============================================================================

-- 1. scan_jobs: per-account isolation, folder scope, and resumable cursor state
ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS account_key TEXT;

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS folder TEXT DEFAULT 'INBOX';

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS history_id TEXT;

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS total_discovered INTEGER DEFAULT 0;

UPDATE public.scan_jobs
SET folder = 'INBOX'
WHERE folder IS NULL;

UPDATE public.scan_jobs
SET total_discovered = 0
WHERE total_discovered IS NULL;

-- Note: Legacy scan_jobs rows keep account_key = NULL and are never resumed by code.

CREATE INDEX IF NOT EXISTS idx_scan_jobs_platform_account_started
  ON public.scan_jobs (platform, account_key, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_scan_jobs_account_folder
  ON public.scan_jobs (platform, account_key, folder, started_at DESC);


-- 2. messages: classification lifecycle, folder tracking, history cursor, and composite upsert key
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS classification_status TEXT DEFAULT 'PENDING';

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS folder TEXT DEFAULT 'INBOX';

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS gmail_labels JSONB DEFAULT '[]'::jsonb;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS history_id TEXT;

-- Backfill existing rows safely
UPDATE public.messages
SET classification_status = CASE
  WHEN category IS NOT NULL AND ai_summary IS NOT NULL AND ai_summary <> '' THEN 'CLASSIFIED'
  ELSE 'PENDING'
END
WHERE classification_status IS NULL;

UPDATE public.messages
SET folder = CASE
  WHEN platform = 'gmail' THEN 'INBOX'
  ELSE COALESCE(folder, 'DIALOG')
END
WHERE folder IS NULL;

UPDATE public.messages
SET gmail_labels = '[]'::jsonb
WHERE gmail_labels IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'messages_classification_status_check'
      AND conrelid = 'public.messages'::regclass
  ) THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_classification_status_check
      CHECK (classification_status IN ('PENDING', 'CLASSIFIED', 'FAILED', 'SKIPPED'));
  END IF;
END $$;

-- Composite upsert key and query indexes for profile-scoped paging
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_platform_account_external
  ON public.messages (platform, account_key, external_id);

CREATE INDEX IF NOT EXISTS idx_messages_scope_received
  ON public.messages (platform, account_key, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_scope_category_received
  ON public.messages (platform, account_key, category, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_scope_classification_status
  ON public.messages (platform, account_key, classification_status);

CREATE INDEX IF NOT EXISTS idx_messages_scope_deletion_status
  ON public.messages (platform, account_key, deletion_status, created_at);


-- 3. telegram_dialogs: persistent, uncapped Telegram dialog store with user override protection
CREATE TABLE IF NOT EXISTS public.telegram_dialogs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_key TEXT NOT NULL,
  dialog_id BIGINT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'group',
  display_type TEXT NOT NULL DEFAULT 'Group',
  title TEXT NOT NULL,
  username TEXT,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_id BIGINT,
  last_message_preview TEXT,
  last_message_at TIMESTAMPTZ,
  topic TEXT,
  suggestion TEXT NOT NULL DEFAULT 'Review',
  suggestion_reason TEXT,
  classification_status TEXT NOT NULL DEFAULT 'PENDING',
  user_override BOOLEAN NOT NULL DEFAULT false,
  user_suggestion TEXT,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_account_dialog_key'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_account_dialog_key
      UNIQUE (account_key, dialog_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_entity_type_check'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_entity_type_check
      CHECK (entity_type IN ('group', 'supergroup', 'channel', 'bot', 'private'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_display_type_check'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_display_type_check
      CHECK (display_type IN ('Group', 'Channel', 'Bot', 'Person'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_suggestion_check'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_suggestion_check
      CHECK (suggestion IN ('Keep', 'Review', 'Leave'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_user_suggestion_check'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_user_suggestion_check
      CHECK (user_suggestion IS NULL OR user_suggestion IN ('Keep', 'Review', 'Leave'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'telegram_dialogs_classification_status_check'
      AND conrelid = 'public.telegram_dialogs'::regclass
  ) THEN
    ALTER TABLE public.telegram_dialogs
      ADD CONSTRAINT telegram_dialogs_classification_status_check
      CHECK (classification_status IN ('PENDING', 'CLASSIFIED', 'FAILED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_telegram_dialogs_account_last_msg
  ON public.telegram_dialogs (account_key, last_message_at DESC);

CREATE INDEX IF NOT EXISTS idx_telegram_dialogs_account_suggestion
  ON public.telegram_dialogs (account_key, suggestion, is_archived);


-- 4. luna_profiles, audit_logs, approval_queue supporting columns & indexes
ALTER TABLE public.luna_profiles
  ADD COLUMN IF NOT EXISTS history_id TEXT;

ALTER TABLE public.luna_profiles
  ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ;

ALTER TABLE public.luna_profiles
  ADD COLUMN IF NOT EXISTS sync_status TEXT DEFAULT 'IDLE';

ALTER TABLE public.luna_profiles
  ADD COLUMN IF NOT EXISTS sync_error TEXT;

UPDATE public.luna_profiles
SET sync_status = 'IDLE'
WHERE sync_status IS NULL;

CREATE INDEX IF NOT EXISTS idx_luna_profiles_platform_account
  ON public.luna_profiles (platform, account_key);

CREATE INDEX IF NOT EXISTS idx_audit_logs_scope_created
  ON public.audit_logs (platform, account_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_approval_queue_scope_status
  ON public.approval_queue (platform, account_key, status, created_at DESC);

-- Ensure singleton luna_settings row id=1 exists safely without overwriting existing config
INSERT INTO public.luna_settings (id, auto_cleanup_enabled, commercial_retention_days)
VALUES (1, false, 90)
ON CONFLICT (id) DO NOTHING;


-- 5. Access Rules (Row Level Security + Privilege Hardening)
ALTER TABLE public.telegram_dialogs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.luna_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.luna_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scan_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;

-- Backend-only tables: zero anon or authenticated direct access
REVOKE ALL ON TABLE public.telegram_dialogs FROM anon, authenticated;
REVOKE ALL ON TABLE public.luna_profiles FROM anon, authenticated;
REVOKE ALL ON TABLE public.luna_settings FROM anon, authenticated;
REVOKE ALL ON TABLE public.scan_jobs FROM anon, authenticated;

GRANT ALL ON TABLE public.telegram_dialogs TO service_role;
GRANT ALL ON TABLE public.luna_profiles TO service_role;
GRANT ALL ON TABLE public.luna_settings TO service_role;
GRANT ALL ON TABLE public.scan_jobs TO service_role;

-- Frontend still performs read-only SELECTs until Part C replaces direct anon reads with FastAPI streams.
-- Revoke all mutating/destructive privileges from anon and authenticated immediately.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.messages FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.audit_logs FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.approval_queue FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.reminders FROM anon, authenticated;

GRANT ALL ON TABLE public.messages TO service_role;
GRANT ALL ON TABLE public.audit_logs TO service_role;
GRANT ALL ON TABLE public.approval_queue TO service_role;
GRANT ALL ON TABLE public.reminders TO service_role;


-- 6. Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
