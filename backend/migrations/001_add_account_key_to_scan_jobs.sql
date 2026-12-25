-- Migration: Add account_key scoping to scan_jobs for multi-profile Gmail isolation
-- Run this script in the Supabase SQL Editor before deploying the updated backend.

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS account_key TEXT;

COMMENT ON COLUMN public.scan_jobs.account_key IS
  'Profile account_key (e.g., Gmail email) owning this scan job. Legacy rows remain NULL and are never resumed.';

CREATE INDEX IF NOT EXISTS idx_scan_jobs_platform_account_started
  ON public.scan_jobs (platform, account_key, started_at DESC);
