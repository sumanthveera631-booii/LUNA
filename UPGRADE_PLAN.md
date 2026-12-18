# LUNA — Prioritized Upgrade & Transformation Plan (`UPGRADE_PLAN.md`)

> **Execution Control:** No application code will be modified until this plan is approved. After approval, each phase will be executed **one phase at a time**, preceded by a Git checkpoint (starting with initializing Git + baseline commit in Phase 2).

---

## Phase Sequence & Approval Gates

### Phase 1: Repository Audit *(Current — Complete)*
- **Outputs:** `PROJECT_AUDIT.md`, `UPGRADE_PLAN.md`, baseline build & syntax measurements.
- **Gate:** Wait for explicit user approval before modifying any code.

---

### Phase 2: Critical Bug Fixes & Security Hardening
- **Git Checkpoint:** `git init`, create baseline commit `chore: baseline before Phase 2`, tag `checkpoint-phase-2`.
- **Changes:**
  1. **Graceful Supabase Initialization (`backend/app/db/supabase_client.py`):** Wrap `create_client` in a safe initializer storing initialization error status so `/health` reports `db_connected: false` instead of crashing Uvicorn on startup.
  2. **Fix 1,000-Row Truncation in `get_system_stats()` (`gmail_client.py`):** Use exact Supabase `count="exact", head=True` queries per status/category (or paginated fetch) so stats remain accurate past 1,000+ messages.
  3. **Fix Blocking Async I/O in `telegram_client.py`:** Offload all synchronous Supabase reads/writes inside `triage_telegram_dialogs()` and `execute_approval_decision()` via `asyncio.to_thread(...)`, and fix `_get_retention_days()` to filter `.eq("id", 1)`.
  4. **Fix `Overview.jsx` KPI Label & `CleanupApprovals.jsx`/`Settings.jsx` Accent:** Separate `Total Messages` vs `Gmail Scan Classified` accurately; replace hardcoded `accent-[#8B5CF6]` with `accent-[var(--accent)]`.
  5. **Harden CORS & Optional Local API Token (`main.py`, `config.py`):** Restrict default CORS origins to configurable `CORS_ORIGINS` (defaulting to `http://localhost:5173,http://127.0.0.1:5173`) and support optional `LUNA_API_SECRET` header check if configured in `.env`.
  6. **Prompt Injection Hardening (`classifier.py`, `chat_assistant.py`):** Wrap untrusted email/Telegram text in explicit `<untrusted_message>` XML delimiters with system-level anti-injection rules.
- **Impact:** Zero schema changes; zero breaking changes to existing API contracts.

---

### Phase 3: Backend & Database Query Optimization
- **Git Checkpoint:** Commit & tag `checkpoint-phase-3`.
- **Changes:**
  1. **Batch Deduplication (`gmail_client.py`, `telegram_client.py`):** Check all `external_id`s in a single `.in_("external_id", ids)` Supabase query before fetching full Gmail metadata or calling Gemini.
  2. **Bulk Commercial Cleanup Endpoint (`main.py`, `gmail_client.py`):** Add `POST /api/cleanup/bulk-decision` sharing a single Gmail service instance across all trashed items, eliminating sequential N+1 waterfalls from `CleanupApprovals.jsx`.
  3. **Account Status Caching (`gmail_client.py`, `main.py`):** Cache `get_connected_gmail_profile()` in memory with a 5-minute TTL (invalidated on `switch_gmail_account()` / `save-email` or `?refresh=true`) so page mounts don't trigger external Gmail `getProfile` + DB `upsert` every time.
  4. **Reuse Gmail Service in Cleanup Cycle (`scheduler.py`, `gmail_client.py`):** Pass a shared `service` instance into `trash_gmail_message(external_id, service=None)` during 90-day cleanup sweeps.
  5. **Fix Chat `external_id` Omission (`chat_assistant.py`):** Include `external_id` directly in `sources` returned by `POST /api/chat/ask` and remove the redundant secondary Supabase fetch in `ChatDrawer.jsx`.
- **Measurement Plan:** Measure API response latency (`GET /api/stats`, `GET /api/accounts/status`, `POST /api/cleanup/bulk-decision` vs sequential) before and after.

---

### Phase 4: AI & Integration Improvements
- **Git Checkpoint:** Commit & tag `checkpoint-phase-4`.
- **Changes:**
  1. **Expanded Zero-Token Heuristics (`heuristics.py`):** Add high-precision deterministic rules (GitHub/CI notifications, standard OTP/bank alerts, calendar invites) to reduce Gemini calls and latency without lowering accuracy.
  2. **AI Router Timeout & Retry Polish (`ai_router.py`):** Add clean per-provider latency tracking (`latency_ms`) and structured error logging, keeping seamless Gemini ↔ Groq failover.
  3. **Telegram Completeness (`telegram_client.py`):** Persist `active_telegram_handle` (`me.username or str(me.id)`) into `luna_settings` on login/triage, and implement real `client.edit_folder(entity, 1)` archival for `ARCHIVE_CHAT` approvals (while keeping `EXIT_GROUP` `delete_dialog()`).
  4. **Unified Reminder Lifecycle (`scheduler.py`, `main.py`):** Add endpoints to list, complete (`DISMISSED`/`COMPLETED`), and snooze (`remind_at + hours`) rows in the existing `reminders` table (no schema change required!).
- **Approval Note:** `ARCHIVE_CHAT` calling `client.edit_folder()` modifies Telegram dialog archive folder only after explicit user approval in `approval_queue`. No schema changes needed.

---

### Phase 5: New Differentiating Features *(All Fully Working, No Mockups)*
- **Git Checkpoint:** Commit & tag `checkpoint-phase-5`.
- **Changes (Zero DB Schema Changes Required — uses existing `messages`, `reminders`, `audit_logs`, `luna_settings`):**
  1. **Executive Daily AI Briefing (`backend/app/agent/briefing.py` + `GET /api/briefing/daily` + Overview widget):** Generates an on-demand or cached daily briefing summarizing unread/high-priority `IMPORTANT` items, due `reminders`, pending `approval_queue` items, and Day 85+ cleanup warnings via `ai_router.py`, complete with direct message citations.
  2. **Interactive Tasks & Reminders Hub (`/tasks` route or dedicated Overview + Inbox Actions):** Manage `reminders` (`ACTIVE`, `SENT`, `COMPLETED`), one-click **Snooze (+4h / +24h)**, **Mark Done**, and jump straight to the source Gmail/Telegram message.
  3. **Sender Intelligence & Override Learning (`GET /api/intelligence/senders` + `classifier.py`):** Aggregates per-sender volume, commercial ratio, and `audit_logs.was_overridden` signals from existing Supabase tables to give users visibility into top senders/noise sources and inject learned sender context into `classify_message()` prompts.
  4. **Custom Triage Rules (Optional Local/Settings-Backed):** Wait — storing custom rules without altering Supabase schema can use a clean backend JSON config file (`backend/app/agent/custom_rules.json` managed via `GET/POST /api/rules`) OR wait for user approval if a new Supabase table is preferred. We will propose `custom_rules.json` (zero schema change) as default unless DB storage is requested.

---

### Phase 6: Complete UI/UX Redesign (Glassmorphism + Neo-Skeuomorphism + Modern Minimalism)
- **Git Checkpoint:** Commit & tag `checkpoint-phase-6`.
- **Changes:**
  1. **Design System Evolution (`index.css`, `ThemeContext.jsx`):** Preserve the user-approved Dark OLED (`#000000` + `#8B5CF6`) and Light Neutral (`#F2F2F2` + `#FFFFFF` + `#2563EB`) palettes + circular `750ms` spreading paint transition while layering refined translucent glassmorphic overlays (`backdrop-filter: blur`), crisp specular hairline highlights paired with soft neo-skeuomorphic elevation, tabular typography, and reduced-motion compliance.
  2. **Frontend Route Code-Splitting & `AccountsContext`:** Lazy-load all page routes + `ChatDrawer` via `React.lazy()` + `Suspense` (bringing initial bundle well under Vite's 500 kB warning) and share `connectedEmail` across views via a lightweight `AccountsContext` + global Toast notification system + React `ErrorBoundary`.
  3. **Redesigned Views:** Upgrade **Overview** (with Daily AI Briefing + Telemetry), **Inbox Explorer** (streamlined triage cards, inline reminder/override actions, refined detail drawer), **Tasks & Reminders** (new view), **Cleanup & Approvals** (bulk progress + sender intelligence badges), **Audit Log** (filterable real-time ledger), and **Settings** (Accounts, Automation Rules, Cleanup Policy, Scheduler Inspector).

---

### Phase 7: Code Cleanup
- **Git Checkpoint:** Commit & tag `checkpoint-phase-7`.
- **Changes (Documented in `CLEANUP_REPORT.md`):**
  - Remove verified unused `frontend/src/components/motion/TextReveal.jsx` (after confirming zero references).
  - Remove obsolete `VITE_GMAIL_ACCOUNT_INDEX` from `frontend/.env.example` (replaced by `active_gmail_email` / `VITE_GMAIL_ACCOUNT_EMAIL`).
  - Pin `groq` version in `backend/requirements.txt` to match the installed `.venv` version (inspected read-only without running `pip install`).
  - Clean unused `PORT` in `config.py` or wire `if __name__ == "__main__": uvicorn.run(...)` cleanly.
  - **Never touch:** `.env`, `credentials.json`, `token.json`, `luna_telegram.session`.

---

### Phase 8: Regression Testing & Final Reports
- **Git Checkpoint:** Commit & tag `checkpoint-phase-8`.
- **Verification & Deliverables:**
  - Add backend `pytest` suite (mocking external Gmail/Telegram/LLM APIs to test heuristics, classifier normalization, AI router failover, stats pagination, batch deduplication, cleanup lifecycle, and all endpoints via `TestClient`).
  - Run `pytest`, `py_compile`, `npm run build`, and measure before/after bundle sizes and API latencies.
  - Produce/update all final deliverables: `FLOW.md`, `IMPLEMENTATION_REPORT.md`, `PERFORMANCE_REPORT.md`, `CLEANUP_REPORT.md`, and `TEST_REPORT.md`.

---

## Approval Request

Please review `PROJECT_AUDIT.md` and `UPGRADE_PLAN.md` and confirm:
1. Are you ready for me to initialize Git (baseline commit) and begin **Phase 2: Critical Bug Fixes & Security Hardening**?
2. Should Custom Triage Rules in Phase 5 use a local backend JSON store (`custom_rules.json`, zero DB schema changes), or would you prefer adding a Supabase table later?
