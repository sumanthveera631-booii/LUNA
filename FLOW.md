# LUNA — Technical System Flow & Architecture Documentation

> **Document Scope:** This file documents the actual implemented codebase in `E:\LUNA` as inspected across `backend/`, `frontend/`, root configuration files, and the Supabase REST OpenAPI schema. Unverified runtime behaviors (e.g., live OAuth/Telethon sessions, external API calls, Supabase Realtime replication settings) are explicitly marked **NEEDS VERIFICATION**.

---

## 1. Project Overview

**LUNA (Liaison for Unified Notifications & Assistance)** is a multi-profile communication triage, archival safety, and conversational retrieval system spanning **Gmail** and **Telegram**.

### Core Purpose & Implemented Capabilities
- **Multi-Profile Isolation:** Stores isolated Gmail OAuth tokens (`backend/profiles/gmail/`) and Telegram Telethon sessions (`backend/profiles/telegram/`) tracked in Supabase `luna_profiles`, scoping stats, `scan_jobs`, messages, approvals, audit logs, and chat per `(platform, account_key)`.
- **7-Category Hierarchical Triage:** Applies deterministic heuristics (`heuristics.py`) before invoking structured Gemini JSON classification (`classifier.py`) to sort emails and Telegram dialogs into 7 primary categories and granular subcategories, with batched `.in_()` duplicate checks.
- **Checkpointed Historical Inbox Scanning:** Paginates through Gmail `INBOX` (`q="in:inbox"`) via `scan_jobs` checkpoints scoped by `account_key` so interrupted scans resume per profile without touching legacy rows.
- **Non-Destructive 90-Day Commercial Cleanup:** Flags high-confidence promotional emails (`PENDING_REVIEW`) and steps through Day 30, 60, 85, and 90 stages before moving unapproved items to **Gmail Trash** (`messages().trash()`)—never calling permanent `messages().delete()`.
- **Smart Telegram Control & Two-Step Safety:** Classifies Telegram entities (`BOTS`, `TRADING_SPAM`, `MOVIES_MEDIA`, `SHOPPING_DEALS`, `FACTS_LEARNING`, `AUTO_ADDED_UNNECESSARY`, `PERSONAL_OTHER`), confirms + delays `Leave` via a 5-second Undo window before `client.delete_dialog()`, and stages unread triage proposals in `approval_queue`.
- **Dual-AI Grounded Chat Drawer:** Answers natural-language questions over profile-scoped Supabase `messages` using Gemini or Groq (`openai/gpt-oss-120b`) with automatic provider failover and source citations.
- **Direct Gmail Deep-Links:** Links Gmail cards and chat citations directly to `https://mail.google.com/mail/u/?authuser=<email>#all/<external_id>` scoped to the active Gmail profile.

### Technology Stack

| Layer | Technology / Package | Version / Notes |
| --- | --- | --- |
| Frontend UI | React + Vite (JavaScript `.jsx`/`.js` only) | `react` `^19.0.0`, `vite` `^6.1.0` |
| Routing & Animation | `react-router-dom`, `motion` (`motion/react`), `lucide-react` | `^7.18.8`, `^12.43.0`, `^0.474.0` |
| Styling & Theme | Tailwind CSS v4 (`@tailwindcss/vite`), CSS custom properties | Dual OLED Dark / Neutral Light + Neumorphism |
| Backend API | FastAPI + Uvicorn + Pydantic | `fastapi==0.115.6`, `uvicorn==0.34.0`, `pydantic==2.14.4` |
| Background Worker | APScheduler (`AsyncIOScheduler`) | `apscheduler==3.11.3` |
| AI Classification & Chat | `google-genai`, `groq` | `google-genai==3.10.0`, `groq` (unpinned in `requirements.txt`) |
| External Connectors | `google-api-python-client`, `google-auth-oauthlib`, `telethon` | `2.204.1`, `1.6.0`, `1.38.1` |
| Database & Realtime | Supabase PostgreSQL (`supabase`, `@supabase/supabase-js`) | `supabase==2.34.2`, `@supabase/supabase-js` `^2.120.1` |

---

## 2. Architecture

LUNA runs as a decoupled client-server application with direct frontend-to-Supabase reads/subscriptions and FastAPI-orchestrated writes, AI inference, and external mailbox/chat mutations.

- **Frontend (`frontend/`):** Single-page React app served by Vite. Reads `messages`, `approval_queue`, `audit_logs` (plus Realtime `INSERT` subscription), and `luna_settings` directly via `@supabase/supabase-js` using the anon key. Triggers mutations, scans, account switching, and AI chat via FastAPI (`VITE_API_URL`).
- **Backend (`backend/`):** FastAPI app managing an embedded `AsyncIOScheduler` via `lifespan`. Uses `supabase` (service key) for all DB reads/writes, `google-genai` / `groq` for AI, Google Gmail REST API v1 for email sync/labeling/trashing, and Telethon for Telegram dialogs.
- **Database (`Supabase`):** PostgreSQL exposed via PostgREST + Realtime (`messages`, `reminders`, `audit_logs`, `scan_jobs`, `luna_settings`, `approval_queue`).

```mermaid
flowchart LR
    User["User Browser / Mobile PWA"]
    FE["React + Vite Frontend<br/>(5 Views + ChatDrawer)"]
    BE["FastAPI Backend +<br/>APScheduler Lifespan"]
    SB["Supabase PostgreSQL<br/>+ Realtime"]
    GM["Gmail API v1<br/>(gmail.modify)"]
    TG["Telegram MTProto<br/>(Telethon)"]
    AI["AI Router<br/>(Gemini / Groq)"]

    User --> FE
    FE -->|"REST JSON (VITE_API_URL)"| BE
    FE -->|"Direct Queries & Realtime"| SB
    BE -->|"Service Key CRUD"| SB
    BE -->|"OAuth2 (token.json)"| GM
    BE -->|"Session (luna_telegram.session)"| TG
    BE -->|"Structured Triage & Chat"| AI
```

---

## 3. Folder Structure

```text
E:\LUNA\
├── .gitignore                          # Ignores .venv, node_modules, .env, *.session, credentials.json, token.json
├── README.md                           # Project overview, taxonomy, 90-day lifecycle, setup & roadmap
├── FLOW.md                             # This technical flow & architecture reference
├── backend/
│   ├── .env                            # Local runtime secrets (not committed)
│   ├── .env.example                    # Backend environment template
│   ├── credentials.json                # Google OAuth client secrets (gitignored)
│   ├── profiles/                       # Isolated per-account token_*.json & tg_*.session files (gitignored)
│   ├── migrations/
│   │   └── 001_add_account_key_to_scan_jobs.sql # Adds scan_jobs.account_key + composite index
│   ├── tests/
│   │   └── test_account_isolation.py   # Mocked pytest suite for account isolation, 404s, and .in_() batching
│   ├── requirements.txt                # Pinned Python dependencies + groq
│   └── app/
│       ├── config.py                   # Loads .env config constants + CORS_ORIGINS + LUNA_API_SECRET
│       ├── main.py                     # FastAPI app (v0.6.0), lifespan hook, CORS, X-LUNA-API-KEY middleware, 19 HTTP routes
│       ├── scheduler.py                # AsyncIOScheduler singleton + 4 background jobs
│       ├── agent/
│       │   ├── heuristics.py           # Deterministic zero-token pre-filter rules
│       │   ├── classifier.py           # TriageDecision schema + Gemini structured classifier + retries
│       │   ├── ai_router.py            # Gemini + Groq chat router with automatic failover
│       │   └── chat_assistant.py       # Profile-scoped Supabase message retrieval + grounded Ask LUNA Q&A
│       ├── connectors/
│       │   ├── profile_manager.py      # Profile CRUD, exact resolve_profile(), and luna_settings sync
│       │   ├── gmail_client.py         # Gmail OAuth, nested labels, triage, account-scoped scan_jobs, trash/restore, stats
│       │   └── telegram_client.py      # Telethon dialog triage, smart entity classifier, bulk leave, CLI login
│       └── db/
│           └── supabase_client.py      # Supabase client initialization, check_db_connection(), get_existing_external_ids()
└── frontend/
    ├── .env / .env.example             # Frontend VITE_* configuration
    ├── index.html                      # PWA meta tags, Plus Jakarta Sans & JetBrains Mono fonts, pre-React data-theme script
    ├── package.json                    # React 19, Vite, Tailwind v4, Motion, Lucide, Router, Supabase
    ├── vite.config.js                  # Vite plugins + Rollup manualChunks vendor splitting
    ├── public/
    │   ├── manifest.json               # Standalone PWA manifest
    │   └── icon.svg                    # App & PWA icon
    └── src/
        ├── main.jsx                    # Mounts <ThemeProvider><App /></ThemeProvider>
        ├── App.jsx                     # MotionConfig, BrowserRouter, lazy routes, sticky header, Sidebar, CommandPalette, UndoToast
        ├── styles/index.css            # Dual-theme tokens, View Transitions, responsive rules, borderless neumorphism & .luna-row
        ├── context/
        │   ├── ThemeContext.jsx        # luna-theme persistence + circular clip-path View Transition
        │   ├── ProfileContext.jsx      # activePlatform, activeGmail/activeTelegram, pre-switch flush hook
        │   └── LunaDataContext.jsx     # SWR cache per platform:account_key, serialized Telegram queue, 5s Undo manager
        ├── components/
        │   ├── Sidebar.jsx             # Responsive sidebar (drawer <768px, rail 768-1023px, full >=1024px) with live counts
        │   ├── PlatformToggle.jsx      # Gmail / Telegram segmented workspace toggle
        │   ├── ProfileSwitcher.jsx     # Profile sheet/popover with /health pulse dot and delete confirmation
        │   ├── CommandPalette.jsx      # Ctrl+K / Cmd+K fuzzy action palette
        │   ├── ThemeToggle.jsx         # Accessible Sun/Moon circular paint toggle button
        │   ├── UndoToast.jsx           # Bottom-center 5s Undo countdown + notices
        │   ├── ErrorBoundary.jsx       # Render error boundary with reload action
        │   ├── chat/ChatDrawer.jsx     # Lazy global Ask LUNA sheet/drawer
        │   └── ui/
        │       ├── OverlayModal.jsx    # Focus trap, scroll lock, Escape & mobile Back-button hook
        │       ├── ConfirmDialog.jsx   # Accessible confirmation modal/bottom sheet
        │       ├── ActionSheet.jsx     # Mobile row actions bottom sheet
        │       └── PageHeader.jsx      # Compact page header with profile pill, refresh age & primary action
        ├── lib/
        │   ├── api.js                  # fetch() wrapper targeting VITE_API_URL + optional X-LUNA-API-KEY
        │   ├── categories.js           # 7-category + 7-smart-group metadata, formatRelativeTime(), Telegram t.me URL helper
        │   ├── messageLinks.js         # Gmail /mail/u/?authuser= deep-link builder
        │   ├── supabase.js             # Frontend Supabase client (anon key)
        │   └── useListKeyboard.js      # J/K/Enter list keyboard navigation + clipboard helper
        └── pages/
            ├── Overview.jsx            # Platform-scoped KPIs, Gmail scan progress, Telegram setup/smart groups
            ├── InboxExplorer.jsx       # Server-side ?category= & search pagination (50/page), Undo cleanup, detail sheet
            ├── TelegramControl.jsx     # Smart entities (limit=300 cached), bulk leave confirm+Undo, triaged Messages tab
            ├── CleanupApprovals.jsx    # Gmail 90-day commercial queue (50/page) + Telegram approval_queue actions
            ├── AuditLog.jsx            # Profile-scoped audit_logs (50/page) + Realtime INSERT channel
            └── Settings.jsx            # Active profiles summary, cleanup policy, manual triggers, scheduler status
```

---

## 4. Startup Flow

### Backend Initialization
1. Uvicorn loads `app.main:app`. Importing `app.main` triggers:
   - `app.config`: calls `load_dotenv()` and reads `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `PORT`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `GROQ_API_KEY`, `GROQ_MODEL`, `AI_PRIMARY_PROVIDER`.
   - `app.db.supabase_client`: initializes `supabase = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)` if both are non-empty (else `None`). **Note:** `create_client()` validates that `SUPABASE_SERVICE_KEY` matches a JWT regex in `supabase==2.34.2`; an invalid key format raises `SupabaseException` at import time.
   - `app.agent.classifier` and `app.agent.ai_router`: instantiate `genai.Client` and `Groq` lazily/conditionally when their respective API keys are present.
2. FastAPI registers CORS (`allow_origins=["*"]`, `allow_credentials=True`, `allow_methods=["*"]`, `allow_headers=["*"]`) and enters `@asynccontextmanager async def lifespan(app)`:
   - Calls `start_scheduler()`, registering 4 jobs on `AsyncIOScheduler` (`poll_new_emails`, `poll_telegram_safe`, `check_reminders`, `run_commercial_cleanup_cycle`) and calling `scheduler.start()`.
   - On shutdown, calls `stop_scheduler()` (`scheduler.shutdown(wait=False)`).
3. Gmail OAuth (`token.json`) and Telegram (`luna_telegram.session`) are **not** opened at startup; they are opened on demand by endpoints or scheduled polls.

### Frontend Initialization
1. `frontend/index.html` executes an inline `<script>` before React mounts to read `localStorage.getItem("luna-theme")` (defaulting to `"dark"`) and set `document.documentElement.setAttribute("data-theme", theme)`.
2. `frontend/src/main.jsx` loads `./styles/index.css` and renders `<ThemeProvider><App /></ThemeProvider>`.
3. `App.jsx` renders `<BrowserRouter>` and `<ShellLayout />`. On mount, `ShellLayout` polls `GET /health` immediately and every `30000` ms to update the TopBar sync badge (`Live Sync` vs `DB Offline` vs `API Offline`).
4. `ChatDrawer` mounts globally alongside the router and fetches the active Gmail email from `GET /api/accounts/status` (falling back to Supabase `luna_settings`).

---

## 5. Frontend Flow

### Routing & Navigation Shell (`App.jsx`, `Sidebar.jsx`, `CommandPalette.jsx`)
- **Responsive Navigation:** `< 768px` renders `Sidebar` as a slide-over drawer with focus trap, scroll lock, `Escape`, and phone Back-button support (no bottom tab bar). `768–1023px` renders a collapsed icon rail (`72px`). `>= 1024px` renders the full sidebar (`264px`) with desktop collapse.
- **Lazy Code Splitting:** All 6 pages and `ChatDrawer` load via `React.lazy()` + `<Suspense>`, with Rollup `manualChunks` splitting vendor libraries and zero page-level exit blocking (`AnimatePresence mode="wait"` is used only on sidebar menu swap).
- **URL-Synced Filters & Keyboard Shortcuts:** Categories (`?category=`) and Telegram smart groups (`?group=`) live in URL query params; `Ctrl+K` / `⌘K` opens `CommandPalette`; `J`/`K`/`Enter` navigates lists when not typing or inside a modal.

| Route | Component | Primary Data Sources | Key Actions |
| --- | --- | --- | --- |
| `/` | `Overview.jsx` | `LunaDataContext` (`GET /api/stats`, `GET /api/scan/status?account_key=...`, `GET /api/telegram/entities`) | Refresh metrics, `POST /api/scan/gmail/historical?account_key=...`, Telegram dialog refresh or setup instructions |
| `/inbox` | `InboxExplorer.jsx` | Supabase `messages` (server-side `?category=`, search, `range` 50/page) | `POST /api/triage/gmail?account_key=...`, 5s Undo `Keep` / `Trash` (max 3 concurrent), `Restore`, `?authuser=` deep-link, detail sheet |
| `/telegram` | `TelegramControl.jsx` | `LunaDataContext` cached entities (`limit=300`), Supabase `messages` (`Messages` tab) | Filter smart groups (`?group=`), confirm + 5s Undo `POST /api/telegram/bulk-leave` with partial failure restoration, `POST /api/triage/telegram?account_key=...` |
| `/cleanup` | `CleanupApprovals.jsx` | Supabase `messages` (`COMMERCIAL`, 50/page), `approval_queue` (`PENDING`, 50/page) | Single/bulk 5s Undo `APPROVE` / `REJECT` / `KEEP`, `Restore from Trash`, `EXIT_GROUP` confirm+Undo vs `ARCHIVE_CHAT`/`REVIEW_SUSPICIOUS` mark reviewed |
| `/audit` | `AuditLog.jsx` | Supabase `audit_logs` (50/page) + Realtime `INSERT` channel | Profile-scoped audit inspection, `Triage` trigger, manual reload |
| `/settings` | `Settings.jsx` | `GET /api/scheduler/status`, Supabase `luna_settings` | Save cleanup policy, run manual triggers (scoped by active `account_key`), inspect APScheduler jobs |

### Dual-Theme & Design System (`index.html`, `styles/index.css`, `ThemeContext.jsx`)
- **Typography:** Loads `Plus Jakarta Sans` (`500/600/700/800`, body weight `500`, headings `-0.025em`) and `JetBrains Mono` (`400/500/600`, `tabular-nums` for counts, badges, IDs, timestamps, `.kbd`).
- **Dark Theme (`:root[data-theme="dark"]`):** OLED `#000000` canvas, `#0A0A0A`/`#121216`/`#171323` surface tones with faint inset rim highlights (`--neu-rim`), `#8B5CF6`/`#A78BFA` purple accents, `#F5F3FF`/`#C4BDD4`/`#9890AA` text.
- **Light Theme (`:root[data-theme="light"]`):** `#F2F2F2` canvas, `#FFFFFF` cards, `#EAEAEA`/`#E1E4EA` secondary surfaces, `#0F0F0F` primary buttons, `#2563EB` blue accent, `#111111`/`#374151`/`#52525B` text.
- **Spreading Paint Reveal & Motion Safety:** `ThemeToggle` triggers `toggleTheme(event)` (`750ms`, `cubic-bezier(0.22, 1, 0.36, 1)`) via `document.startViewTransition` or WAAPI fallback, respecting `prefers-reduced-motion` (`MotionConfig reducedMotion="user"`). Hover lift/scale is gated behind `@media (hover: hover) and (pointer: fine)` and dense `.luna-row` items transition background color only.

---

## 6. Backend Flow

All endpoints are registered directly on `app` in `backend/app/main.py` (no separate `APIRouter` modules are used).

| Method & Path | Handler | Request Params / Body | Behavior / Delegated Function |
| --- | --- | --- | --- |
| `GET /health` | `health_check` | — | Returns `{"status": "ok", "service": "LUNA", "db_connected": check_db_connection()}` |
| `POST /api/triage/gmail` | `trigger_gmail_triage` | Query: `limit: int = 10` | Calls `triage_unread_emails(max_results=limit)` |
| `POST /api/scan/gmail/historical` | `trigger_historical_scan` | Query: `batch_size: int = 25` | Calls `run_historical_scan(batch_size=batch_size)` |
| `GET /api/scan/status` | `scan_status` | — | Calls `get_latest_scan_status()`; returns `{"status": "IDLE", ...}` if none |
| `POST /api/cleanup/decision` | `cleanup_decision` | JSON: `{message_id, action: "APPROVE"\|"REJECT"\|"KEEP"}` | Calls `handle_cleanup_decision(...)` (404 on `LookupError`) |
| `POST /api/cleanup/restore` | `cleanup_restore` | JSON: `{message_id}` | Calls `handle_cleanup_restore(...)` (404 on `LookupError`) |
| `GET /api/stats` | `stats` | — | Calls `get_system_stats()` aggregating `messages` and `scan_jobs` |
| `POST /api/triage/telegram` | `trigger_telegram_triage` | Query: `limit: int = 15` | `await triage_telegram_dialogs(limit=limit)` |
| `POST /api/approvals/decide` | `decide_approval` | JSON: `{approval_id, action: "APPROVE"\|"REJECT"}` | `await execute_approval_decision(...)` (404 on `LookupError`) |
| `POST /api/settings/cleanup` | `update_cleanup_settings` | JSON: `{auto_cleanup_enabled, commercial_retention_days >= 1}` | Upserts `luna_settings` `id=1`, logs `UPDATED_CLEANUP_SETTINGS` |
| `GET /api/scheduler/status` | `scheduler_status` | — | Calls `get_scheduler_status()` |
| `POST /api/scheduler/run-cleanup-now` | `run_cleanup_now` | — | `await run_commercial_cleanup_cycle()` |
| `POST /api/chat/ask` | `ask_luna_chat` | JSON: `{question, platform, provider}` | `await asyncio.to_thread(answer_user_question, ...)` |
| `GET /api/accounts/status` | `accounts_status` | — | Returns `gmail` profile, `telegram` status, and `luna_settings` `id=1` |
| `POST /api/accounts/gmail/switch` | `accounts_gmail_switch` | — | `await asyncio.to_thread(switch_gmail_account)` |
| `POST /api/accounts/gmail/save-email` | `accounts_gmail_save_email` | JSON: `{email}` | Validates `@`, upserts `luna_settings.active_gmail_email`, logs `UPDATED_ACTIVE_GMAIL_EMAIL` |
| `POST /api/accounts/telegram/disconnect` | `accounts_telegram_disconnect` | — | Calls `disconnect_telegram_account()` |

---

## 7. Authentication & Integrations

### Gmail OAuth2 (`backend/app/connectors/gmail_client.py`)
- **Scope:** `["https://www.googleapis.com/auth/gmail.modify"]` (allows reading, labeling, starring, trashing, and untrashing; never permanent deletion).
- **Flow:** `get_gmail_service()` loads `backend/token.json`. If expired and a `refresh_token` exists, it refreshes via `google.auth.transport.requests.Request()`. Otherwise, `InstalledAppFlow.from_client_secrets_file("credentials.json", SCOPES).run_local_server(port=0)` launches a local browser OAuth consent flow and writes `token.json`.
- **Account Sync & Switching:** `get_connected_gmail_profile()` calls `users().getProfile(userId="me")` and upserts `active_gmail_email` into `luna_settings` (`id=1`). `switch_gmail_account()` unlinks `token.json` and runs a fresh local OAuth flow.

### Supabase (`backend/app/db/supabase_client.py` & `frontend/src/lib/supabase.js`)
- **Backend:** Uses `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` (bypasses RLS). `check_db_connection()` runs `.table("audit_logs").select("id").limit(1).execute()`.
- **Frontend:** Uses `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`. Because no Supabase Auth user login exists in the frontend, table reads and Realtime subscriptions rely on your Supabase RLS/table policies allowing anon access (**NEEDS VERIFICATION** on live Supabase policy configuration).

### AI Providers (`classifier.py`, `ai_router.py`)
- **Classification (`classifier.py`):** Uses `google.genai.Client` (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`) with `response_mime_type="application/json"`, `response_schema=TriageDecision`, `temperature=0.1`, and `thinking_config=ThinkingConfig(thinking_level="minimal")`. Retries up to 3 times on transient errors (`429`, `500`, `502`, `503`, `504`, `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `RESOURCE_EXHAUSTED`, `TIMEOUT`) with `2**(attempt+1)` exponential backoff.
- **Chat (`ai_router.py`):** Supports `gemini` (`google-genai`) and `groq` (`Groq`, default `GROQ_MODEL=openai/gpt-oss-120b`). Tries `preferred_provider` (or `AI_PRIMARY_PROVIDER`) first; on any exception, automatically fails over to the secondary provider and sets `fallback_used=True`.

### Telegram Userbot (`backend/app/connectors/telegram_client.py`)
- **Auth:** Uses `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` with session file `backend/luna_telegram.session`.
- **One-Time Interactive Login:** Executed manually via `python -m app.connectors.telegram_client` (`__main__` block using `with TelegramClient(...)`). FastAPI/APScheduler calls `get_telegram_client()` which connects non-interactively and raises `RuntimeError` if unauthorized.

---

## 8. Email Processing Flow

LUNA supports two Gmail ingestion paths in `gmail_client.py`, both sharing `_classify_and_store_message()`:

1. **Fetching Message IDs:**
   - **Unread Triage (`triage_unread_emails`):** Lists `q="is:unread in:inbox"` up to `max_results` (`1..100`).
   - **Historical Scan (`run_historical_scan`):** Resumes the latest `scan_jobs` row (`status in {"RUNNING", "PAUSED"}`) or creates a new one, then lists `q="in:inbox"` with `maxResults=batch_size` (`1..100`) and `pageToken=job.next_page_token`.
2. **Deduplication:** `get_existing_message(gmail_id)` queries `messages` where `platform="gmail"` and `external_id=gmail_id`. Existing records are skipped.
3. **Metadata Extraction:** `extract_email_data()` calls `messages().get(..., format="metadata", metadataHeaders=["From", "Subject", "Date", "List-Unsubscribe"])`, parses sender name/address (`email.utils.parseaddr`), extracts snippet, checks `"UNREAD" not in labelIds` to preserve `is_read`, and parses `Date` / `internalDate` to UTC ISO-8601.
4. **Classification:** `classify_message(email_data)` checks `run_heuristics()` first; if `None`, calls Gemini and enforces `_normalize_decision()`.
5. **Gmail Labeling (Non-Destructive):** `apply_classification_labels()` ensures nested labels (`<primary>/<subcategory>` plus any `secondary_labels`) via `ensure_label()`, adds `"STARRED"` when `primary_category == "IMPORTANT"` and `suggested_priority == "HIGH"`, and calls `messages().modify(addLabelIds=...)` without touching `UNREAD` or `INBOX`.
6. **Persistence & Side Effects:**
   - `save_message()` inserts into `messages` (setting `deletion_status="PENDING_REVIEW"` and `deletion_scheduled_at = now + retention_days` when `deletion_eligible=True`, else `"NONE"`).
   - `create_reminder_if_needed()` inserts an `ACTIVE` row into `reminders` if `action_required` or `deadline` is present.
   - `log_audit()` records `TRIAGED_UNREAD` or `HISTORICAL_CLASSIFIED` in `audit_logs`.
7. **Display & Deep-Linking:** `InboxExplorer.jsx` queries `messages` directly from Supabase, renders category/platform cards, opens a detail drawer on click, and constructs `https://mail.google.com/mail/u/?authuser=<connectedEmail>#all/<external_id>`.

---

## 9. Classification System

### Heuristic Pre-Filter (`backend/app/agent/heuristics.py`)
Runs before Gemini to avoid LLM calls on obvious patterns:
1. **Promotional Rule:** `"list-unsubscribe"` header present **AND** any of `("unsubscribe", "% off", "sale", "promo", "limited time", "deal")` in `title + snippet` -> `COMMERCIAL` / `"Promotional Offers"`, `confidence=0.96`, `suggested_priority="LOW"`, `deletion_eligible=True`.
2. **Transactional Rule:** `"noreply"` or `"no-reply"` in `sender_handle` **AND** any of `("receipt", "order", "invoice")` in `title` -> `TRANSACTIONS` / `"Receipts & Invoices"`, `confidence=0.93`, `suggested_priority="LOW"`, `deletion_eligible=False`.

### Hierarchical Taxonomy (`backend/app/agent/classifier.py`)

`TriageDecision` returns: `primary_category`, `subcategory`, `secondary_labels`, `ai_summary` (max 20 words), `confidence` (`0.0–1.0`), `reasoning`, `action_required` (`bool`), `deadline` (`str | None`), `suggested_priority` (`HIGH` / `MEDIUM` / `LOW`), `suggested_action`, and `deletion_eligible` (`bool`).

| Primary Category | Prompt Subcategories | Mapped `urgency_score` | Gmail Action | Telegram Action (`triage_telegram_dialogs`) |
| --- | --- | --- | --- | --- |
| `IMPORTANT` | Internships & Jobs, Interview & Assessments, Results & Selection, Deadlines & Applications, College & Academics, Action Required, Financial & Payment Alerts | `HIGH`=5, `MEDIUM`=3, `LOW`=1 | Label `IMPORTANT/<Subcategory>` (+ `STARRED` if `HIGH`); reminder if action/deadline | Store in `messages`; reminder if `action_required` |
| `COMMERCIAL` | Advertisements, Promotional Offers, Marketing Campaigns, Product Promotions | Same priority map | Label `COMMERCIAL/<Subcategory>`; queue `PENDING_REVIEW` if `deletion_eligible` | Store as `PENDING_REVIEW`; stage `EXIT_GROUP` or `ARCHIVE_CHAT` in `approval_queue` |
| `NEWSLETTERS` | Technology & AI, Developer Updates, Career Updates, Educational Content | Same priority map | Label `NEWSLETTERS/<Subcategory>` (+ `secondary_labels`) | Store in `messages`; reminder if `action_required` |
| `PERSONAL` | Friends & Family, College Communication, Personal Conversations | Same priority map | Label `PERSONAL/<Subcategory>` | Store in `messages`; reminder if `action_required` |
| `TRANSACTIONS` | Receipts & Invoices, Bank & UPI Alerts, Orders & Deliveries, Bookings & Reservations | Same priority map | Label `TRANSACTIONS/<Subcategory>` | Store in `messages`; reminder if `action_required` |
| `LOW_PRIORITY` | Social Notifications, Automated Notifications, Community Updates | Same priority map | Label `LOW_PRIORITY/<Subcategory>` | Store in `messages`; reminder if `action_required` |
| `SPAM_SUSPICIOUS` | Suspected Phishing, Suspicious Attachments, Unwanted Spam | Same priority map | Label `SPAM_SUSPICIOUS/<Subcategory>` (never from promo copy alone) | Store in `messages`; stage `REVIEW_SUSPICIOUS` in `approval_queue` |

### Safety Invariant (`_normalize_decision`)
```python
is_safe_commercial = (
    decision.get("primary_category") == "COMMERCIAL"
    and float(decision.get("confidence", 0.0)) >= 0.80
    and not decision.get("action_required", False)
)
decision["deletion_eligible"] = bool(
    decision.get("deletion_eligible", False) and is_safe_commercial
)
```

---

## 10. Commercial Cleanup

1. **Detection & Staging:** Emails/dialogs classified as `COMMERCIAL` with `deletion_eligible=True` are saved with `deletion_status="PENDING_REVIEW"`, `keep_permanent=False`, `reminder_stage=0`, and `deletion_scheduled_at = now + commercial_retention_days` (default `90` from `luna_settings`).
2. **UI Review (`CleanupApprovals.jsx`):** Lists all `category="COMMERCIAL"` rows ordered by `created_at` ascending, displaying a `Day X / {retentionDays}` progress bar. Users can select individual or multiple `PENDING_REVIEW` rows and call `POST /api/cleanup/decision`:
   - `APPROVE`: Calls `trash_gmail_message(external_id)` (`messages().trash()`), sets `deletion_status="TRASHED"`, `deletion_eligible=False`, `keep_permanent=False`, logs `CLEANUP_APPROVED_TRASHED`.
   - `REJECT`: Sets `deletion_status="REJECTED"`, `deletion_eligible=False`, logs `CLEANUP_REJECTED` (`was_overridden=True`).
   - `KEEP`: Sets `deletion_status="KEPT"`, `deletion_eligible=False`, `keep_permanent=True`, `deletion_scheduled_at=None`, logs `CLEANUP_KEPT_PERMANENT` (`was_overridden=True`).
3. **Automated Retention Lifecycle (`run_commercial_cleanup_cycle` in `scheduler.py`):**
   - Runs daily at `09:00` (or manually via `POST /api/scheduler/run-cleanup-now`).
   - Aborts immediately if `luna_settings` (`id=1`) has `auto_cleanup_enabled == False`.
   - Evaluates `days_elapsed = (now - created_dt).days` on rows where `category="COMMERCIAL"`, `deletion_eligible=True`, `keep_permanent=False`, `deletion_status="PENDING_REVIEW"`:
     - `>= 30` (`reminder_stage < 30`): sets `reminder_stage=30`, logs `CLEANUP_REMINDER_DAY_30`.
     - `>= 60` (`reminder_stage < 60`): sets `reminder_stage=60`, logs `CLEANUP_REMINDER_DAY_60`.
     - `>= 85` (`reminder_stage < 85`): sets `reminder_stage=85`, logs `CLEANUP_FINAL_WARNING_DAY_85`.
     - `>= retention_days`: calls `trash_gmail_message(external_id)` (Gmail only), sets `deletion_status="TRASHED"`, `reminder_stage=90`, logs `AUTO_TRASHED_90D`.
4. **Restoration:** For any `TRASHED` row, clicking **Restore from Trash** calls `POST /api/cleanup/restore` -> `restore_gmail_message(external_id)` (`messages().untrash()`), sets `deletion_status="RESTORED"`, `keep_permanent=True`, `deletion_scheduled_at=None`, and logs `CLEANUP_RESTORED`.

---

## 11. Database Design

Columns, types, required fields, and explicit foreign keys below were inspected directly from the live Supabase PostgREST OpenAPI specification.

### Tables Overview

- **`messages`** (PK: `id`, required: `id`, `platform`, `external_id`, `sender_name`, `ai_summary`, `category`, `received_at`):
  `id` (string), `platform` (string), `source` (string), `external_id` (string), `sender_name` (string), `sender_handle` (string), `title` (string), `snippet` (string), `ai_summary` (string), `category` (string), `subcategory` (string), `secondary_labels` (jsonb), `urgency_score` (integer), `priority` (string), `confidence` (number), `reasoning` (string), `action_required` (boolean), `deadline` (string), `suggested_action` (string), `deletion_eligible` (boolean), `keep_permanent` (boolean), `deletion_status` (string), `deletion_scheduled_at` (string), `reminder_stage` (integer), `is_read` (boolean), `received_at` (string), `created_at` (string).
- **`reminders`** (PK: `id`, FK: `message_id -> messages.id`, required: `id`, `remind_at`):
  `id` (string), `message_id` (string), `remind_at` (string), `reminder_count` (integer), `status` (string), `created_at` (string).
- **`audit_logs`** (PK: `id`, logical link via `message_id`—no DB FK constraint in OpenAPI metadata, required: `id`, `platform`, `action_type`, `target_summary`, `reasoning`):
  `id` (string), `platform` (string), `action_type` (string), `action` (string), `target_summary` (string), `reasoning` (string), `confidence` (number), `was_overridden` (boolean), `details` (jsonb), `message_id` (string), `created_at` (string).
- **`scan_jobs`** (PK: `id`, required: `id`, `platform`):
  `id` (string), `platform` (string), `next_page_token` (string), `status` (string), `total_processed` (integer), `total_classified` (integer), `total_skipped` (integer), `total_failed` (integer), `started_at` (string), `updated_at` (string).
- **`luna_settings`** (PK: `id`, required: `id`):
  `id` (integer, row `1` used as singleton config), `auto_cleanup_enabled` (boolean), `commercial_retention_days` (integer), `active_gmail_email` (string), `active_telegram_handle` (string), `updated_at` (string).
- **`approval_queue`** (PK: `id`, required: `id`, `platform`, `target_id`, `target_name`, `proposed_action`, `ai_reasoning`):
  `id` (string), `platform` (string), `target_id` (string), `target_name` (string), `proposed_action` (string), `ai_reasoning` (string), `spam_ratio` (number), `status` (string), `created_at` (string).

### ER Diagram

```mermaid
erDiagram
    messages ||--o{ reminders : "FK message_id"
    messages ||--o{ audit_logs : "logical message_id"

    messages {
        string id PK
        string platform
        string external_id
        string sender_name
        string title
        string category
        string subcategory
        jsonb secondary_labels
        string priority
        number confidence
        boolean action_required
        boolean deletion_eligible
        string deletion_status
        integer reminder_stage
        string received_at
    }

    reminders {
        string id PK
        string message_id FK
        string remind_at
        integer reminder_count
        string status
        string created_at
    }

    audit_logs {
        string id PK
        string platform
        string action_type
        string target_summary
        string reasoning
        boolean was_overridden
        jsonb details
        string message_id
        string created_at
    }

    scan_jobs {
        string id PK
        string platform
        string next_page_token
        string status
        integer total_processed
        integer total_classified
        integer total_skipped
        integer total_failed
    }

    luna_settings {
        integer id PK
        boolean auto_cleanup_enabled
        integer commercial_retention_days
        string active_gmail_email
        string active_telegram_handle
    }

    approval_queue {
        string id PK
        string platform
        string target_id
        string target_name
        string proposed_action
        number spam_ratio
        string status
    }
```

---

## 12. Background Jobs

Configured in `backend/app/scheduler.py` using `AsyncIOScheduler` with `max_instances=1` and `replace_existing=True`:

| Job ID | Trigger | Execution Details | Error Handling & Retries |
| --- | --- | --- | --- |
| `poll_new_emails` | Interval: 10 minutes | Runs `triage_unread_emails(10)` in `asyncio.to_thread` | `try/except` logs error without stopping scheduler; Gemini classifier retries 3x internally |
| `poll_telegram_safe` | Interval: 15 minutes | Checks `has_telegram_session()` + `TELEGRAM_API_ID` & `TELEGRAM_API_HASH`; skips quietly if unready, else awaits `triage_telegram_dialogs(15)` | `try/except` logs error; zero crash if session not created |
| `check_reminders` | Interval: 30 minutes | Queries `reminders` (`status="ACTIVE"`, `remind_at <= now`), updates `status="SENT"`, increments `reminder_count`, logs `SENT_REMINDER` | `try/except` logs error and returns `{"error": ...}` |
| `run_commercial_cleanup_cycle` | Cron: daily 09:00 | Checks `luna_settings` `id=1` `auto_cleanup_enabled`; processes Day 30/60/85 stages and Day `>= retention_days` Gmail Trash | `try/except` logs error and returns `{"status": "error", ...}` |

---

## 13. Data Flow Diagrams

### Workflow 1: Gmail Triage & Historical Scan

```mermaid
flowchart TD
    Start["Trigger: Scheduler (10m) or POST /api/scan/gmail/historical"] --> List["Gmail messages().list()<br/>(is:unread in:inbox OR in:inbox + pageToken)"]
    List --> Dedup{"external_id exists<br/>in messages?"}
    Dedup -- Yes --> Skip["Increment skipped; next message"]
    Dedup -- No --> Extract["extract_email_data() +<br/>run_heuristics()"]
    Extract --> HeurHit{"Heuristic<br/>matched?"}
    HeurHit -- Yes --> Norm["Normalize TriageDecision"]
    HeurHit -- No --> Gemini["Gemini Structured Output<br/>(TriageDecision + 3x retry)"]
    Gemini --> Norm
    Norm --> Label["ensure_label() + messages().modify()<br/>(preserve UNREAD & INBOX)"]
    Label --> Save["Insert messages + conditional reminders + audit_logs"]
    Save --> Job["Update scan_jobs checkpoint (if historical)"]
```

### Workflow 2: 90-Day Commercial Cleanup & Restore

```mermaid
flowchart TD
    Day0["Day 0: COMMERCIAL & confidence >= 0.80"] --> Queue["messages.deletion_status = PENDING_REVIEW"]
    Queue --> UserDec{"User Decision in<br/>CleanupApprovals?"}
    UserDec -- "KEEP / REJECT" --> Hold["Set KEPT or REJECTED;<br/>deletion_eligible = false"]
    UserDec -- "APPROVE" --> Trash["gmail.messages().trash() -> TRASHED"]
    UserDec -- "No Decision" --> Cron["Daily 09:00 Cleanup Cycle<br/>(if auto_cleanup_enabled)"]
    Cron --> Stage["Day 30 / 60 / 85 reminder_stage<br/>+ audit_logs warnings"]
    Stage --> Day90{"days_elapsed >=<br/>retention_days?"}
    Day90 -- Yes --> Trash
    Trash --> Restore["User clicks Restore -> messages().untrash()<br/>-> RESTORED + keep_permanent=true"]
```

### Workflow 3: Telegram Triage & Two-Step Exit

```mermaid
sequenceDiagram
    participant S as Scheduler / API
    participant TG as telegram_client.py
    participant AI as classifier.py
    participant DB as Supabase
    participant UI as CleanupApprovals.jsx

    S->>TG: triage_telegram_dialogs(limit=15)
    TG->>TG: get_dialogs() -> filter unread_count > 0
    TG->>AI: classify_message(normalized_dialog)
    AI-->>TG: TriageDecision
    TG->>DB: Insert into messages + audit_logs
    alt COMMERCIAL or SPAM_SUSPICIOUS
        TG->>DB: Insert PENDING row into approval_queue
    end
    UI->>DB: Fetch approval_queue (status=PENDING)
    UI->>S: POST /api/approvals/decide (APPROVE or REJECT)
    alt APPROVE and proposed_action == EXIT_GROUP
        S->>TG: client.delete_dialog(target_id)
    end
    S->>DB: Update approval_queue.status + log audit_logs
```

### Workflow 4: Dual-AI Ask LUNA Chat Drawer

```mermaid
sequenceDiagram
    participant User as User (ChatDrawer.jsx)
    participant API as POST /api/chat/ask
    participant Chat as chat_assistant.py
    participant DB as Supabase messages
    participant Router as ai_router.py

    User->>API: {question, platform, provider}
    API->>Chat: answer_user_question()
    Chat->>DB: Fetch recent + IMPORTANT/action_required rows (<=30)
    Chat->>Router: generate_chat_response(system, prompt, preferred)
    Router->>Router: Try primary provider (Gemini or Groq)
    alt Primary fails (rate limit/timeout/error)
        Router->>Router: Failover to secondary provider (fallback_used=true)
    end
    Router-->>Chat: {text, provider_used, fallback_used}
    Chat-->>User: {answer, sources, provider_used, fallback_used}
    User->>DB: Hydrate missing source external_id (if Gmail)
```

---

## 14. Environment Variables

### Backend (`backend/.env` — see `backend/.env.example`)

| Variable | Purpose | Required | Default |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Supabase project REST URL | Yes | `""` |
| `SUPABASE_SERVICE_KEY` | Supabase legacy JWT `service_role` key | Yes | `""` |
| `PORT` | Defined in `config.py` (CLI `--port` controls Uvicorn) | No | `8000` |
| `GEMINI_API_KEY` | Google Gemini API key for classification & chat | Yes (for Gemini) | `""` |
| `GEMINI_MODEL` | Gemini model ID | No | `gemini-3.5-flash-lite` |
| `TELEGRAM_API_ID` | Telegram app `api_id` from `my.telegram.org` | For Telegram | `""` |
| `TELEGRAM_API_HASH` | Telegram app `api_hash` from `my.telegram.org` | For Telegram | `""` |
| `GROQ_API_KEY` | Groq API key for chat & failover | For Groq / failover | `""` |
| `GROQ_MODEL` | Groq model identifier | No | `openai/gpt-oss-120b` |
| `AI_PRIMARY_PROVIDER` | Default chat router primary (`gemini` or `groq`) | No | `gemini` |

### Frontend (`frontend/.env` — see `frontend/.env.example`)

| Variable | Purpose | Required | Default |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL for browser client | Yes | `undefined` (`supabase=null` if unset) |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon/public key for browser client | Yes | `undefined` |
| `VITE_API_URL` | Base URL of FastAPI backend | No | `http://localhost:8000` |
| `VITE_GMAIL_ACCOUNT_INDEX` | Listed in `.env.example`; unused by current `messageLinks.js` | No | `0` |
| `VITE_GMAIL_ACCOUNT_EMAIL` | Optional fallback email read by `messageLinks.js` | No | `""` |

---

## 15. Installation & Execution (Windows PowerShell)

### 1. Backend Setup & Run
```powershell
cd E:\LUNA\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env
# Populate secrets in E:\LUNA\backend\.env and place credentials.json in E:\LUNA\backend\
uvicorn app.main:app --reload --port 8000
```

### 2. Optional One-Time Telegram Session Login
```powershell
cd E:\LUNA\backend
.\.venv\Scripts\Activate.ps1
python -m app.connectors.telegram_client
```

### 3. Frontend Setup & Run
```powershell
cd E:\LUNA\frontend
npm install
Copy-Item .env.example .env
# Populate VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_URL in E:\LUNA\frontend\.env
npm run dev
```

---

## 16. Error Handling

- **`SupabaseException: Invalid API key` on startup:** `supabase==2.34.2` validates `SUPABASE_SERVICE_KEY` as a JWT (`header.payload.signature`). Newer `sb_secret_...` keys fail unless using the Legacy `service_role` JWT key.
- **`GEMINI_API_KEY is not configured` / `All AI providers failed`:** Raised when classification runs without `GEMINI_API_KEY`, or when both Gemini and Groq fail/lack keys during `/api/chat/ask`.
- **Transient Gemini Failures (`429`, `500`, `502`, `503`, `504`, `TIMEOUT`):** `classifier.py` retries up to 3 times (`2s`, `4s`, `8s` wait). Note: `ai_router.py` does not loop retries; it fails over immediately to the secondary provider.
- **Per-Message Scan Failures:** `triage_unread_emails` and `run_historical_scan` catch per-message exceptions, append to `errors`, increment `total_failed`, and record `SCAN_ERROR` in `audit_logs`. If `messages().list()` fails during historical scan, `scan_jobs.status` is marked `"FAILED"`.
- **Telegram Unauthorized:** `poll_telegram_safe()` skips quietly when `luna_telegram.session` or API credentials are absent. Manual `/api/triage/telegram` raises HTTP `500` with setup instructions.
- **Frontend Network / Supabase Errors:** Each page displays inline error banners without crashing the shell; `Overview` and `App.jsx` report `API Offline` / `DB Offline`.

---

## 17. Security

- **Secret Isolation:** `.gitignore` excludes `.env`, `*.session`, `credentials.json`, and `token.json`. Backend uses `SUPABASE_SERVICE_KEY` only on the server; frontend only receives `VITE_SUPABASE_ANON_KEY`.
- **Non-Destructive Gmail Scope:** `SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]` prevents permanent mailbox deletion. Automated and approved cleanups only call `messages().trash()` (recoverable in Gmail Trash for 30 days).
- **Confidence Guard & Anti-Phishing Rule:** Emails are only eligible for cleanup if `primary_category == "COMMERCIAL"`, `confidence >= 0.80`, and `action_required == False`. Gemini is explicitly instructed never to mark emails as phishing based solely on promotional copy.
- **Two-Step Telegram Control:** `delete_dialog()` is never invoked automatically; it executes only on `POST /api/approvals/decide` with `action="APPROVE"` and `proposed_action="EXIT_GROUP"`.
- **Security Caveats / Gaps:**
  - FastAPI CORS allows `allow_origins=["*"]` and API endpoints do not enforce user/bearer authentication (designed for local single-user operation; unsafe to expose publicly without auth + restricted CORS).
  - Frontend relies on Supabase anon key access to `messages`, `approval_queue`, `audit_logs`, and `luna_settings`; RLS configuration on the remote Supabase project **NEEDS VERIFICATION**.

---

## 18. Feature Status

| Feature | Status | Details & Gaps |
| --- | --- | --- |
| FastAPI health, stats & CORS/API-key middleware | **Implemented** | `CORS_ORIGINS` + optional `X-LUNA-API-KEY` header; live `/health` & `/api/stats` (**NEEDS VERIFICATION** via live test run) |
| 7-Category Heuristics + Gemini Classifier | **Implemented** | `heuristics.py` + `classifier.py` with `TriageDecision` schema & batched `.in_()` dedup |
| Multi-Profile Gmail & Telegram Isolation | **Implemented** | `profile_manager.py`, `scan_jobs.account_key` SQL migration (`001_add_account_key_to_scan_jobs.sql`), `404` on unknown keys; `backend/tests/test_account_isolation.py` awaits `pytest` installation |
| 90-Day Commercial Cleanup & Restore | **Implemented** | UI 5s Undo + concurrency-3 bulk runner + daily 09:00 cron; no backend undo endpoint after `KEEP`/`REJECT` commits or archive/unarchive endpoint |
| Telegram Userbot Connector, Smart Control & Approvals | **Partially Implemented** | Smart entity classification + serialized `bulk-leave` (`0.35s` pacing) + confirm & 5s Undo; `ARCHIVE_CHAT` & `REVIEW_SUSPICIOUS` only mark reviewed in LUNA DB without Telegram API calls; no UI/API Telegram login or dialog rejoin |
| APScheduler Background Worker | **Implemented** | 4 jobs wired into FastAPI `lifespan` (polls active profile per platform) |
| Dual-AI Router & Half-Page/Full-Sheet Chat Drawer | **Implemented** | `chat_assistant.py` returns `external_id` in `sources` scoped by `account_key`/`account_keys`; `groq` version remains unpinned in `requirements.txt` |
| Responsive Design System, Command Palette & Undo Safety | **Implemented** | `Plus Jakarta Sans` + `JetBrains Mono`, drawer/rail/sidebar, `Ctrl+K` palette, `J`/`K`/`Enter`, 50/page pagination, `ErrorBoundary`, visibility background Undo cancellation (live mobile touch **NEEDS VERIFICATION**) |
| Due Reminder UI / Pub/Sub Real-Time Push | **Planned / Missing** | `check_reminders()` marks `SENT` in DB/Audit Log; no dedicated frontend reminder surface or Gmail Pub/Sub webhook handler |

---

## 19. Developer Guide

1. **Add a Frontend Page:** Create `frontend/src/pages/NewPage.jsx`, add an entry to `NAV_ITEMS` in `frontend/src/App.jsx`, and register `<Route path="/new" element={<NewPage />} />` inside `<Routes>`. Use `.luna-card.neu-card`, `.neu-button`, `.neu-inset`, and theme CSS variables (`var(--surface)`, `var(--text-primary)`, etc.).
2. **Add a Backend API Route:** Define a Pydantic request model (if needed) and route handler directly in `backend/app/main.py` (or introduce `APIRouter` modules under `backend/app/routes/`), calling service functions via `asyncio.to_thread()` if they use synchronous I/O (`supabase`, `google-api-python-client`, `google-genai`, `groq`).
3. **Add a New AI Heuristic or Category:** Update `run_heuristics()` in `backend/app/agent/heuristics.py` returning the full 11-key `TriageDecision` dict shape. If adding categories, update `TriageDecision.primary_category` + `SYSTEM_PROMPT` in `classifier.py`, `PRIMARY_CATEGORIES` in `gmail_client.py`, and `CATEGORIES` in `frontend/src/lib/categories.js`.
4. **Add a Background Job:** Define an `async def` job in `backend/app/scheduler.py` wrapped in `try/except`, register it in `start_scheduler()` with `max_instances=1` and `replace_existing=True`.
5. **Add or Alter Database Tables:** Apply SQL migrations in Supabase SQL Editor, verify column visibility via PostgREST `/rest/v1/`, and update queries in `gmail_client.py`, `telegram_client.py`, `chat_assistant.py`, or frontend `supabase.from(...)` calls.

---

## 20. End-to-End Example (Tracing One Email)

Suppose an unread promotional email (`"50% off Dev Gear"`, `List-Unsubscribe` header present) arrives in Gmail:

1. **Retrieval:** Either `poll_new_emails()` (every 10 min) or `POST /api/scan/gmail/historical` fetches the message ID (`msg_id`) via `service.users().messages().list(...)`.
2. **Deduplication & Extraction:** `get_existing_message(msg_id)` confirms it is not in `messages`. `extract_email_data()` fetches `From`, `Subject`, `Date`, `List-Unsubscribe`, `snippet`, and `labelIds` (preserving `is_read` and `INBOX`).
3. **Classification:** `classify_message()` calls `run_heuristics()`. Because `list-unsubscribe` and `"% off"` match `PROMO_KEYWORDS`, it returns `primary_category="COMMERCIAL"`, `subcategory="Promotional Offers"`, `confidence=0.96`, `deletion_eligible=True` without spending Gemini tokens.
4. **Gmail Mutation & Storage:** `apply_classification_labels()` creates/fetches `COMMERCIAL` and `COMMERCIAL/Promotional Offers` via `ensure_label()` and adds that label ID via `messages().modify()`. `save_message()` inserts the row into `messages` with `deletion_status="PENDING_REVIEW"`, `deletion_scheduled_at = now + 90 days`, and `reminder_stage=0`. `log_audit()` records `TRIAGED_UNREAD` (or `HISTORICAL_CLASSIFIED`) in `audit_logs`.
5. **Frontend Visibility:**
   - `AuditLog.jsx` receives the `audit_logs` `INSERT` event via Supabase Realtime.
   - `InboxExplorer.jsx` displays the card; clicking its external link opens `https://mail.google.com/mail/u/?authuser=<active_gmail_email>#all/<msg_id>`.
   - `CleanupApprovals.jsx` displays the item under **Commercial 90-Day Review Queue** with `Day 0 / 90`.
6. **Final User Action:**
   - **Approve Trash:** Clicking **Approve Trash** calls `POST /api/cleanup/decision` (`action="APPROVE"`), which invokes `messages().trash()`, updates `deletion_status="TRASHED"`, and logs `CLEANUP_APPROVED_TRASHED`.
   - **Optional Restore:** Clicking **Restore from Trash** calls `POST /api/cleanup/restore`, invokes `messages().untrash()`, sets `deletion_status="RESTORED"` + `keep_permanent=True`, and logs `CLEANUP_RESTORED`.
