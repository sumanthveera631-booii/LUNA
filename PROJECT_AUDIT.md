# LUNA — Comprehensive Repository Audit (`PROJECT_AUDIT.md`)

> **Audit Date:** 2026-12-18  
> **Scope:** Full static and baseline-build inspection of `E:\LUNA` (`backend/`, `frontend/`, root config, and Supabase PostgREST OpenAPI metadata).  
> **Constraint:** Zero application code or database schema modifications were made during this audit.

---

## 1. Executive Summary & Measured Baselines

| Check | Result | Notes |
| --- | --- | --- |
| Git Repository | `NO_GIT_REPO` | No `.git` directory exists in `E:\LUNA`; must initialize git and create an initial baseline commit before Phase 2. |
| Backend Python Compilation | `PASS` (`exit 0`) | `python -m py_compile` passed across all 10 Python files in `backend/app/`. |
| Backend Automated Tests | `MISSING` | Zero `pytest` unit or integration tests exist. |
| Frontend Production Build | `PASS` with warning (`12.86s`) | `vite v6.4.6` transformed 2,052 modules. `dist/assets/index-Dg7sytXV.js` is **699.33 kB** (`203.10 kB` gzip), triggering Vite's `> 500 kB` single-chunk warning. |
| Frontend Linting / Tests | `MISSING` | `package.json` has `dev`, `build`, `preview` scripts only; no ESLint/Vitest setup. |

---

## 2. Critical Bugs & Correctness Issues

1. **Silent 1,000-Row Truncation in `get_system_stats()` (`backend/app/connectors/gmail_client.py:686-725`)**
   - `db.table("messages").select("category, deletion_status, deletion_scheduled_at").execute()` fetches rows without pagination or SQL count aggregation. PostgREST defaults to a maximum of 1,000 rows per request, so once `messages` exceeds 1,000 records, `total_messages`, `category_counts`, `pending_deletions`, and `trashed_count` will silently undercount.
2. **Synchronous Blocking Inside `async def triage_telegram_dialogs()` (`backend/app/connectors/telegram_client.py:89-285`)**
   - `triage_telegram_dialogs` is `async def`, yet runs synchronous `supabase` HTTP queries (`_get_retention_days`, `messages` select/insert, `reminders.insert`, `approval_queue.insert`, `_log_tg_audit`) directly on the FastAPI/APScheduler asyncio event loop, stalling concurrent requests while waiting on Supabase I/O.
3. **Unprotected Module-Import Crash Risk in `supabase_client.py` (`backend/app/db/supabase_client.py:4-8`)**
   - `create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)` executes unguarded at module import time. Any malformed key (e.g., `sb_secret_...` instead of a JWT) crashes Uvicorn startup instead of degrading gracefully so `/health` can report `db_connected: false`.
4. **Inconsistent `luna_settings` Lookup (`gmail_client.py:167`, `telegram_client.py:53`)**
   - `_get_retention_days()` uses `.select("commercial_retention_days").limit(1)` without `.eq("id", 1)`, whereas `scheduler.py`, `main.py`, and `Settings.jsx` explicitly read/upsert row `id = 1`.
5. **Sequential Bulk Cleanup Waterfall (`frontend/src/pages/CleanupApprovals.jsx:88-105`)**
   - `handleBulkDecision()` loops through `selectedIds` and awaits `POST /api/cleanup/decision` one-by-one sequentially. Each call re-opens `token.json` and rebuilds the Google Discovery client (`build("gmail", "v1", ...)`), causing multi-second delays on bulk selections.
6. **Overview `Classified` KPI Fallback Mixes Metrics (`frontend/src/pages/Overview.jsx:78-83`)**
   - `value: totalClassified || stats?.total_messages || 0` substitutes total cross-platform messages when `scan_jobs.total_classified` is `0`, while pairing it with `Skipped duplicates: ${totalSkipped}` from Gmail-only `scan_jobs`.
7. **Incomplete Telegram Approval Actions & Missing Handle Persistence (`backend/app/connectors/telegram_client.py:323-393`)**
   - `execute_approval_decision()` only performs a Telegram action when `proposed_action == "EXIT_GROUP"`. `ARCHIVE_CHAT` and `REVIEW_SUSPICIOUS` only update `approval_queue.status = "APPROVED"` without archiving/muting in Telegram.
   - `disconnect_telegram_account()` clears `active_telegram_handle`, but neither `__main__` login nor `triage_telegram_dialogs()` ever populates `active_telegram_handle`.
8. **Hardcoded Purple Checkbox Accent in Light Mode (`CleanupApprovals.jsx:269`, `Settings.jsx:128`)**
   - Uses `accent-[#8B5CF6]` instead of `var(--accent)` (`#2563EB` in Light Mode).

---

## 3. Performance Bottlenecks & Unnecessary API Calls

1. **Repeated External Gmail `getProfile` + DB `upsert` on Every Page Mount (`gmail_client.py:728-756`, `InboxExplorer.jsx`, `ChatDrawer.jsx`, `Settings.jsx`)**
   - Every mount of `InboxExplorer`, `Settings`, and `ChatDrawer` (plus every open/close of `ChatDrawer`) calls `GET /api/accounts/status`, which synchronously opens `token.json`, builds a Gmail Discovery client, hits Google's `users().getProfile(userId="me")` over the network, and writes an `upsert` to `luna_settings`.
2. **N+1 Per-Message Deduplication & Gmail Discovery Rebuild (`gmail_client.py`, `scheduler.py`)**
   - `triage_unread_emails()` and `run_historical_scan()` issue a separate Supabase `SELECT` per `gmail_id` before skipping duplicates, instead of batch-checking all IDs in one `.in_("external_id", ids)` query.
   - `trash_gmail_message()` and `restore_gmail_message()` rebuild the Gmail service client on every call during `run_commercial_cleanup_cycle()`.
3. **Secondary Frontend Supabase Round-Trip for Chat Citations (`chat_assistant.py:150-163`, `ChatDrawer.jsx:86-101`)**
   - `answer_user_question()` omits `external_id` from `sources`, forcing `ChatDrawer.jsx` to perform a follow-up `messages.select("id, external_id").in("id", ...)` query on every chat answer containing Gmail citations.
4. **Over-Broad Chat Context Fetch (`chat_assistant.py:64-85`)**
   - Fetches 120 recent messages + 30 important messages (`150` rows) in two separate queries on every question and ranks in Python without database-side keyword filtering.
5. **Monolithic Frontend JS Bundle (`699.33 kB`)**
   - `App.jsx` statically imports all 5 pages and `ChatDrawer`, preventing route-level code splitting.
6. **Scroll-Into-View Effect Dependency in `ChatDrawer.jsx:68-72`**
   - Triggers `scrollIntoView` cleanly when messages change, and previously re-fetched `/api/accounts/status` on every `isOpen` toggle.

---

## 4. Security Weaknesses

1. **Invalid / Overly Permissive CORS Configuration (`backend/app/main.py:42-48`)**
   - `allow_origins=["*"]` combined with `allow_credentials=True` violates browser CORS credentials rules and permits any local/remote origin to issue mutating POST requests (`cleanup/decision`, `approvals/decide`, `accounts/gmail/switch`, `settings/cleanup`).
2. **No Backend Authentication / Local Secret Header**
   - All 17 endpoints are completely unauthenticated. While intended for local single-user use, any process or malicious webpage on the user's machine can invoke `/api/accounts/gmail/switch`, `/api/cleanup/decision`, or `/api/approvals/decide`.
3. **Prompt Injection Risk in Classifier & Chat (`classifier.py:92-99`, `chat_assistant.py:137-142`)**
   - Untrusted email subjects/snippets and Telegram messages are concatenated directly into LLM prompts without structural delimiters or explicit untrusted-data framing.
4. **Unverified Supabase RLS Policies on Anon Key (`frontend/src/lib/supabase.js`)**
   - The frontend reads `messages`, `approval_queue`, `audit_logs`, and `luna_settings` directly via `VITE_SUPABASE_ANON_KEY` without user auth. Remote RLS policy strictness **NEEDS VERIFICATION**.

---

## 5. Architecture, UX & Codebase Hygiene Findings

1. **Reminders Have No User-Facing UI Surface:** `reminders` rows are created during triage and marked `SENT` by `check_reminders()` every 30 minutes, but users can only see raw `SENT_REMINDER` entries in `AuditLog.jsx` — there is no **Tasks & Reminders** view or actionable due-reminder notification center (complete/snooze/dismiss).
2. **No Daily AI Briefing or Override Learning Loop:** `audit_logs` records `was_overridden`, yet nothing aggregates sender override history or synthesizes a daily priority briefing.
3. **Unused / Leftover Artifacts:**
   - `frontend/src/components/motion/TextReveal.jsx` — unused anywhere in `frontend/`.
   - `backend/app/config.py` `PORT` — defined but unused by `main.py` or Uvicorn CLI.
   - `frontend/.env.example` `VITE_GMAIL_ACCOUNT_INDEX` — obsolete since `messageLinks.js` switched to `?authuser=<email>`.
   - `backend/requirements.txt` `groq` — unpinned (`groq` without `==version`).
   - Redundant DB payload fields (`platform` + `source`, `action_type` + `action`).
4. **No `React` ErrorBoundary or Toast System:** Unhandled component render errors blank the app; API feedback relies on small inline strings that disappear on navigation.
5. **`FLOW.md` Accuracy Check:** Inspected `FLOW.md` accurately reflects the current 17 endpoints, 6 tables, and gaps (including `TextReveal.jsx`, `PORT`, `external_id` omission, and `ARCHIVE_CHAT`). It will be updated cleanly at the end of the upgrade phases to reflect all implemented changes.

---

## 6. Prioritized Issue Matrix

| Priority | Category | Finding |
| --- | --- | --- |
| **P0 (Critical)** | Correctness / Bug | 1,000-row silent truncation in `get_system_stats()`; blocking sync Supabase calls in `async def triage_telegram_dialogs()`; unguarded `create_client()` import crash risk |
| **P0 (Critical)** | Security | CORS `allow_origins=["*"]` + `allow_credentials=True`; unauthenticated mutating endpoints; prompt-injection framing |
| **P1 (High)** | Performance | Repeated Gmail `getProfile` + DB `upsert` on every page mount; N+1 `messages` duplicate checks; sequential bulk cleanup; `699 kB` monolithic JS bundle |
| **P1 (High)** | Reliability | Gmail service client rebuilt per trash/restore; `_get_retention_days()` missing `.eq("id", 1)`; `chat_assistant.py` omitting `external_id` |
| **P2 (Medium)** | Features / UX | No Tasks & Reminders UI (`reminders` table underused); no Daily AI Briefing; no sender intelligence / override feedback; `Overview` KPI fallback confusion; hardcoded `#8B5CF6` checkbox |
| **P3 (Low)** | Cleanup / Hygiene | Unused `TextReveal.jsx`, obsolete `VITE_GMAIL_ACCOUNT_INDEX`, unpinned `groq`, missing `pytest` suite |
