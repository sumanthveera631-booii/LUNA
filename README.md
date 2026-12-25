# LUNA — Liaison for Unified Notifications & Assistance

> **Multi-account Gmail & Telegram communication triage, uncapped dialog management, permission-based cleanup, and grounded Dual-AI retrieval.**

LUNA is a local-first React + FastAPI + Supabase application that separates high-signal messages (deadlines, interviews, personal conversations, financial records) from promotional and noisy traffic across **Gmail** and **Telegram**, with strict per-account isolation and non-destructive cleanup guardrails.

---

## Table of Contents

1. [Features & Implementation Status](#1-features--implementation-status)
2. [Architecture](#2-architecture)
3. [File Guide](#3-file-guide)
4. [Setup & Database Migrations](#4-setup--database-migrations)
5. [Environment Variables](#5-environment-variables)
6. [Run, Build & Test](#6-run-build--test)
7. [Gmail & Telegram Sign-In](#7-gmail--telegram-sign-in)
8. [User Guide](#8-user-guide)
9. [API Routes](#9-api-routes)
10. [Database Design](#10-database-design)
11. [Sync, Background Jobs & Classification](#11-sync-background-jobs--classification)
12. [Security Model](#12-security-model)
13. [Troubleshooting](#13-troubleshooting)
14. [Limitations, Unverified Items & Roadmap](#14-limitations-unverified-items--roadmap)

---

## 1. Features & Implementation Status

> **Accuracy Note:** Static syntax checks, mocked FastAPI `TestClient` suites (mocking Supabase, Gmail, and Telethon), and the Vite production build have been verified locally. Live runtime behavior against external Google, Telegram, Gemini, Groq, and Supabase Realtime services is marked **unverified** unless tested locally with your credentials.

| Feature | Status | Notes |
| --- | --- | --- |
| Multi-profile isolation (`luna_profiles`, `backend/profiles/`) | Implemented (mock-tested) | Separate Gmail OAuth tokens (`token_*.json`) & Telegram sessions (`tg_*.session`); unknown `account_key` returns `404` |
| Platform workspace switcher (`Gmail` / `Telegram`) | Implemented (build-verified) | Isolates Overview, Mail/Chats, Cleanup, Audit Log, Settings, and Chat scoping |
| Gmail resumable metadata sync (`ALL`, `INBOX`, `SENT`, `SPAM`, `TRASH`) | Implemented (mock-tested) | `scan_jobs` checkpoints scoped per `(account_key, folder)` + `.in_()` batch dedup |
| Gmail batch AI classification + zero-token heuristics | Implemented (mock-tested) | `heuristics.py` fast path + Gemini structured JSON (`7` categories, `3` UI groups); live Gemini calls **unverified** |
| Non-destructive commercial cleanup (`gmail.modify`) | Implemented (mock-tested) | Only `APPROVED` + `CLASSIFIED` + non-`SENT` items eligible; Day 30/60/85 reminders; Gmail Trash + 30d recovery; Restore endpoint |
| Telegram uncapped dialog sync (`telegram_dialogs`) | Implemented (mock-tested) | Uses `iter_dialogs()` (includes archived); classifies `display_type`, `topic`, `suggestion`; preserves `user_override=True` across resyncs |
| Telegram multi-select bulk Leave (`0.35s` pacing) | Implemented (mock-tested) | Refuses `Person` (`private`) chats; requires confirmation dialog + 5s Undo delay before calling Telegram |
| In-app Telegram sign-in (Phone code + QR + 2FA) | Implemented (mock-tested) | Local-only `/api/telegram/auth/*`; `sent.type`/`next_type` hints, `ResendCodeRequest`, `qr_login()` + `segno` SVG; live Telegram servers **unverified** |
| Dual-AI grounded Chat Drawer (`Gemini` ↔ `Groq` failover) | Implemented (build-verified) | Profile-scoped Supabase retrieval with Gmail `?authuser=` and public `t.me/` links; live LLM/chat execution **unverified** |
| Startup Schema Guard & APScheduler worker | Implemented (mock-tested) | Probes schema once, pauses blocked jobs, returns readable `503` with migration path |
| Dual-Theme (OLED Dark / Soft Light) + Mobile PWA | Implemented (build-verified) | `Plus Jakarta Sans` + `JetBrains Mono`, borderless neumorphism, circular View Transition, `Ctrl+K` Command Palette |
| Telegram real-time update listener / Gmail `history.list` incremental sync | Planned (Part C) | Schema & `history_id` cursor fields exist; periodic APScheduler polling currently active |

---

## 2. Architecture

### System Overview

```mermaid
flowchart LR
    User["User Browser / Mobile PWA"]
    FE["React 19 + Vite Frontend<br/>Overview · All mail/Chats · Cleanup · Settings · ChatDrawer"]
    BE["FastAPI Backend (:8000)<br/>+ APScheduler Lifespan"]
    SB["Supabase PostgreSQL<br/>+ Realtime"]
    GM["Gmail API v1<br/>(gmail.modify OAuth2)"]
    TG["Telegram MTProto<br/>(Telethon)"]
    AI["AI Router<br/>(Gemini / Groq Failover)"]

    User --> FE
    FE -->|"REST JSON (VITE_API_URL)"| BE
    FE -->|"Direct Reads & Realtime (Anon Key)"| SB
    BE -->|"Service Key CRUD"| SB
    BE -->|"backend/profiles/gmail/token_*.json"| GM
    BE -->|"backend/profiles/telegram/tg_*.session"| TG
    BE -->|"Triage & Chat"| AI
```

### In-App Telegram Sign-In Flow

```mermaid
sequenceDiagram
    participant UI as TelegramAuthModal.jsx
    participant API as FastAPI /api/telegram/auth/*
    participant TG as Telethon (Isolated _pending_auth Session)
    participant PM as profile_manager + Live Sync

    alt Phone Sign-In
        UI->>API: POST /start { phone }
        API->>TG: send_code_request(phone)
        TG-->>API: SentCode(type, next_type, phone_code_hash)
        API-->>UI: { flow_id, masked_phone, delivery_message, resend_message }
        UI->>API: POST /verify-code { flow_id, code }
    else QR Code Sign-In
        UI->>API: POST /qr/start
        API->>TG: qr_login() + async wait()
        API-->>UI: { flow_id, qr_svg (segno), expires_in }
        loop Poll every 1.8s
            UI->>API: GET /qr/status/{flow_id}
        end
    end

    opt Two-Step Verification Enabled
        API-->>UI: { step: "password" }
        UI->>API: POST /verify-password { flow_id, password }
    end

    API->>PM: Move temp session -> tg_<id>.session, register_profile(activate=True)
    API->>PM: start_live_telegram_sync(account_key)
    API-->>UI: { status: "CONNECTED", profile, sync_started: true }
```

---

## 3. File Guide

```text
E:\LUNA\
├── .gitignore                          # Ignores .env*, credentials.json, token*.json, profiles/, *.session*, node_modules/, .venv/, dist/
├── README.md                           # Unified technical & user documentation (this file)
├── backend/
│   ├── .env.example                    # Backend environment variable template
│   ├── requirements.txt                # Python dependencies (FastAPI, Uvicorn, Supabase, google-genai, groq, Telethon, APScheduler, segno)
│   ├── migrations/
│   │   └── 002_luna_schema_sync.sql    # Idempotent SQL migration for all tables, columns, indexes, grants & PostgREST reload
│   ├── profiles/                       # Gitignored isolated OAuth tokens (gmail/) & Telethon sessions (telegram/)
│   ├── tests/
│   │   └── test_account_isolation.py   # 11 mocked tests covering isolation, safety rules, schema guard, delivery types, QR & 2FA
│   └── app/
│       ├── config.py                   # Loads .env constants (Supabase, Gemini, Groq, Telegram, CORS_ORIGINS, LUNA_API_SECRET)
│       ├── main.py                     # FastAPI app (v0.6.0), lifespan, SchemaGuard handler, TelegramAuthError handler, local-only guard, 31 routes
│       ├── scheduler.py                # AsyncIOScheduler singleton with 5 jobs (Gmail poll, Telegram poll, reminders, cleanup, auth expiry)
│       ├── agent/
│       │   ├── heuristics.py           # Zero-token deterministic promo & transactional pre-filter
│       │   ├── classifier.py           # TriageDecision schema + Gemini JSON classifier with prompt-injection delimiters & retries
│       │   ├── ai_router.py            # Gemini <-> Groq dual-provider chat failover
│       │   └── chat_assistant.py       # Profile-scoped Supabase search + grounded Ask LUNA assistant
│       ├── connectors/
│       │   ├── profile_manager.py      # Profile CRUD, sanitized file paths, luna_settings sync, safe file deletion
│       │   ├── gmail_client.py         # OAuth, metadata-first folder scan, batch classify, nested labels, cleanup/restore, stats
│       │   └── telegram_client.py      # Auth flows (phone + QR + 2FA), live client registry, uncapped dialog sync, bulk leave, triage
│       └── db/
│           ├── supabase_client.py      # Safe Supabase client initialization, health check, batched get_existing_external_ids()
│           └── schema_guard.py         # Startup schema verification, job-pause mapping, SchemaIncompleteError (503)
└── frontend/
    ├── .env.example                    # Frontend VITE_* environment variable template
    ├── index.html                      # PWA metadata, Plus Jakarta Sans & JetBrains Mono fonts, theme boot script
    ├── package.json                    # React 19, Vite 6, Tailwind v4, Motion, Lucide, React Router 7, Supabase JS
    ├── vite.config.js                  # Tailwind + React plugins + Rollup manualChunks vendor splitting
    ├── public/
    │   ├── manifest.json               # Standalone PWA manifest
    │   └── icon.svg                    # App icon
    └── src/
        ├── main.jsx                    # Mounts <ThemeProvider><App /></ThemeProvider>
        ├── App.jsx                     # MotionConfig, BrowserRouter, lazy routes, redirects, CommandPalette, ChatDrawer, UndoToast
        ├── styles/index.css            # Dual OLED/Light CSS tokens, View Transitions, borderless neumorphism, focus/tap targets
        ├── context/
        │   ├── ThemeContext.jsx        # Theme persistence + circular clip-path spreading transition
        │   ├── ProfileContext.jsx      # activePlatform, Gmail/Telegram profiles, pre-switch pending flush
        │   └── LunaDataContext.jsx     # Stale-while-revalidate store per platform:account_key, serialized Telegram queue, 5s Undo engine
        ├── components/
        │   ├── Sidebar.jsx             # Responsive nav (mobile drawer <768px, tablet rail 768-1023px, full sidebar >=1024px)
        │   ├── PlatformToggle.jsx      # Gmail | Telegram segmented workspace switch
        │   ├── TelegramAuthModal.jsx   # Phone code + QR login + 2FA modal/sheet with Resend countdown & backdrop guard
        │   ├── CommandPalette.jsx      # Ctrl+K / Cmd+K fuzzy navigation & actions
        │   ├── ThemeToggle.jsx         # Animated Sun/Moon toggle
        │   ├── UndoToast.jsx           # 5-second Undo countdown toast + status notices
        │   ├── ErrorBoundary.jsx       # Render fallback UI
        │   ├── chat/ChatDrawer.jsx     # Half-page desktop / full-screen mobile Ask LUNA drawer
        │   └── ui/
        │       ├── OverlayModal.jsx    # Focus trap, scroll lock, Escape & Back-button support
        │       ├── ConfirmDialog.jsx   # Confirmation dialog for destructive actions
        │       ├── ActionSheet.jsx     # Mobile row-actions bottom sheet
        │       └── PageHeader.jsx      # Title, clickable active profile pill (-> Settings), refresh age & action buttons
        ├── lib/
        │   ├── api.js                  # fetch() wrapper for VITE_API_URL + optional X-LUNA-API-KEY
        │   ├── categories.js           # 7 categories, 3 Gmail groups, Gmail folders, Telegram types/suggestions, date helpers
        │   ├── messageLinks.js         # Gmail ?authuser= deep-link & public Telegram t.me/<username> link builders
        │   ├── supabase.js             # Frontend Supabase anon client
        │   └── useListKeyboard.js      # J/K/Enter list keyboard navigation & clipboard copy
        └── pages/
            ├── Overview.jsx            # 4-stage pipeline cards (Sync, Classify, Review, Clean up) + category/dialog breakdown
            ├── InboxExplorer.jsx       # All mail view with folder/group/category filter chips, search, Sync & Classify Batch
            ├── TelegramControl.jsx     # Chats view (uncapped dialogs, type/suggestion/archived chips, persistent overrides, bulk Leave)
            ├── CleanupApprovals.jsx    # Gmail 90-day commercial review + Telegram approval_queue actions
            ├── AuditLog.jsx            # Profile-scoped audit_logs (50/page) + Realtime INSERT feed (embedded in Settings)
            └── Settings.jsx            # Account lists (add/switch/reconnect/remove), Cleanup policy, triggers, scheduler, Audit Log tab
```

---

## 4. Setup & Database Migrations

### Prerequisites
- **Python 3.12+**
- **Node.js 20+**
- A **Supabase** project
- **Google Cloud OAuth2 credentials** (`credentials.json`, Gmail API enabled, Desktop App client)
- **Gemini API key** (plus optional **Groq API key** for chat failover)
- **Telegram API credentials** (`api_id` and `api_hash` from [my.telegram.org](https://my.telegram.org))

### Backend Installation (Windows PowerShell)

```powershell
cd E:\LUNA\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
pip install segno==1.6.1
copy .env.example .env
# Place Google OAuth credentials.json inside E:\LUNA\backend\
```

### Frontend Installation (Windows PowerShell)

```powershell
cd E:\LUNA\frontend
npm install
copy .env.example .env
```

### Database Migration

Before running full triage/sync against Supabase, execute [002_luna_schema_sync.sql](file:///e:/LUNA/backend/migrations/002_luna_schema_sync.sql) once in your **Supabase SQL Editor**.
- The script is **idempotent** (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, constraint checks, no `DROP` or `TRUNCATE`).
- It ends with `NOTIFY pgrst, 'reload schema';` so PostgREST picks up new tables/columns immediately.
- If the backend is already running when you apply the migration, call `POST /api/system/schema/recheck` (or restart Uvicorn) to resume paused scheduler jobs cleanly.

---

## 5. Environment Variables

Never commit real secrets. Populate local `.env` files using placeholders below:

### Backend (`backend/.env`)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Yes | `""` | Supabase project URL |
| `SUPABASE_SERVICE_KEY` | Yes | `""` | Supabase `service_role` JWT key (bypasses RLS) |
| `PORT` | No | `8000` | Config port constant (pass `--port` to Uvicorn if customized) |
| `GEMINI_API_KEY` | Yes (for AI triage) | `""` | Google Gemini API key |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Model used for structured triage and Gemini chat |
| `GROQ_API_KEY` | No | `""` | Optional secondary AI key for Ask LUNA failover |
| `GROQ_MODEL` | No | `openai/gpt-oss-120b` | Model used when routing chat to Groq |
| `AI_PRIMARY_PROVIDER` | No | `gemini` | Preferred chat provider (`gemini` or `groq`) |
| `TELEGRAM_API_ID` | Yes (for Telegram) | `""` | Integer App `api_id` from `my.telegram.org` |
| `TELEGRAM_API_HASH` | Yes (for Telegram) | `""` | App `api_hash` from `my.telegram.org` |
| `CORS_ORIGINS` | No | `http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173` | Comma-separated allowed browser origins |
| `LUNA_API_SECRET` | No | `""` | Optional shared header checked against `X-LUNA-API-KEY` on `/api/*` |

### Frontend (`frontend/.env`)

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Yes | `""` | Supabase project URL for browser queries & Realtime |
| `VITE_SUPABASE_ANON_KEY` | Yes | `""` | Public Supabase `anon` key |
| `VITE_API_URL` | No | `http://localhost:8000` | Base URL of the FastAPI backend |
| `VITE_LUNA_API_KEY` | No | `""` | Optional value sent as `X-LUNA-API-KEY` (visible in browser bundle; **not** user auth) |

---

## 6. Run, Build & Test

### Start Backend & Frontend (Development)

```powershell
# Terminal 1 — Backend (from E:\LUNA\backend with .venv active)
uvicorn app.main:app --port 8000
# Note: Avoid --reload while testing multi-step Telegram phone/QR sign-in, because file changes reset in-memory auth flows.

# Terminal 2 — Frontend (from E:\LUNA\frontend)
npm run dev
```

### Build & Syntax Checks

```powershell
# Frontend production build
cd E:\LUNA\frontend
npm run build

# Backend Python syntax check
cd E:\LUNA
.\backend\.venv\Scripts\python.exe -m py_compile backend\app\main.py backend\app\scheduler.py backend\app\connectors\gmail_client.py backend\app\connectors\telegram_client.py backend\app\connectors\profile_manager.py backend\app\db\schema_guard.py
```

### Mocked Backend Tests
All backend tests live in [test_account_isolation.py](file:///e:/LUNA/backend/tests/test_account_isolation.py) using mocked Supabase, Gmail, and Telethon clients (never touching real accounts):

```powershell
# If pytest is installed:
cd E:\LUNA\backend
pytest

# Or without pytest installed (standalone runner used in verification):
# See backend/tests/test_account_isolation.py for the 11 test_* functions.
```

---

## 7. Gmail & Telegram Sign-In

### Gmail (OAuth2)
1. Place your Google Cloud Desktop App `credentials.json` inside `backend/`.
2. Open **Settings → Gmail accounts → Add Gmail**.
3. Complete the local Google OAuth consent screen (`https://www.googleapis.com/auth/gmail.modify`).
4. LUNA saves `backend/profiles/gmail/token_<sanitized_email>.json`, activates the profile, and starts Gmail stats/sync isolation. (Legacy `backend/token.json` is auto-migrated when listing profiles.)

### Telegram (In-App Phone Code or QR Code)
1. Add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to `backend/.env` and install `segno==1.6.1`.
2. Open **Settings → Telegram accounts → Add Telegram account** (or click **Reconnect** on an existing profile).
3. **Note:** LUNA signs into **existing** Telegram accounts only and **cannot create a new Telegram account** (register in the official Telegram app first).
4. Choose either:
   - **Phone code:** Enter phone number with `+` country code → LUNA reports exact delivery channel (`SentCodeTypeApp`, `Sms`, `Call`, `MissedCall`, `EmailCode`, or blocks unsupported methods with a clear message) and what **Resend** will trigger (`ResendCodeRequest` via `next_type`) → enter code → enter 2FA password if requested.
   - **Sign in with QR:** Scan the SVG QR code in Telegram Mobile (**Settings → Devices → Link Desktop Device**). Expired QR tokens auto-refresh (~30s); if 2FA is enabled, LUNA transitions into the two-step password prompt.
5. On completion, LUNA closes the temporary SQLite session, moves it to `backend/profiles/telegram/tg_<id>.session`, activates it in `luna_profiles`, and starts the live sync client without restarting the backend.
6. **Removal:** Clicking Remove + confirming stops the live client, attempts `client.log_out()`, and deletes the local `.session` and SQLite lock files.
*(Fallback headless CLI login remains available via `python -m app.connectors.telegram_client` inside `backend/`.)*

---

## 8. User Guide

- **Navigation:**
  - **Gmail workspace:** `Overview` (`/`), `All mail` (`/inbox`), `Cleanup` (`/cleanup`), `Settings` (`/settings`).
  - **Telegram workspace:** `Overview` (`/overview` → `/`), `Chats` (`/telegram`), `Cleanup` (`/cleanup`), `Settings` (`/settings`).
  - Legacy `/audit` redirects to `/settings?tab=audit`; mismatched routes (`/inbox` ↔ `/telegram`) redirect to the active platform's workspace.
  - Active account badge in the header links directly to **Settings**.
- **Gmail Workflow:**
  1. On **Overview** (or **All mail**), click **Sync Mail** to fetch metadata across `ALL`, `INBOX`, `SENT`, `SPAM`, or `TRASH` (`classification_status="PENDING"`).
  2. Click **Classify Batch** to run heuristics + Gemini classification in quota-aware batches (`15` per batch).
  3. Filter **All mail** by folder (`All mail`, `Inbox`, `Sent`, `Spam`, `Trash`), group (`Needs attention`, `Records`, `Can clean up`, `Unclassified`), or any of the 7 categories.
  4. Review commercial promotions in **Cleanup** (`Approve Trash`, `Reject`, `Keep Permanently`) with a 5-second Undo bar and one-click `Restore from Trash`.
- **Telegram Workflow:**
  1. Synced dialogs appear uncapped in **Chats** (including archived chats) with unread count, preview, `display_type` (`Group`, `Channel`, `Bot`, `Person`), `topic`, and `suggestion` (`Keep`, `Review`, `Leave`).
  2. Open any dialog to inspect or override its suggestion (`Keep` / `Review` / `Leave` — `Leave` is always blocked for `Person` chats); saved overrides (`user_override=True`) survive future resyncs.
  3. Use **Select** (or **Select Leave**) + **Leave Selected** to confirm and leave noisy groups/channels/bots after a 5-second Undo delay.
- **Ask LUNA Chat & Shortcuts:**
  - Press `Ctrl+K` / `⌘K` to open the Command Palette; use `J` / `K` / `Enter` in lists.
  - Click the bottom-right launcher to open **Ask LUNA** (`Auto`, `Gemini`, or `Groq`) with clickable source cards opening Gmail (`?authuser=<email>`) or public Telegram links (`https://t.me/<username>`).

---

## 9. API Routes

All 31 routes registered in [main.py](file:///e:/LUNA/backend/app/main.py):

| Method & Path | Access / Guard | Purpose |
| --- | --- | --- |
| `GET /health` | Public / local | Service health, DB connectivity, and `schema_ready` summary |
| `POST /api/system/schema/recheck` | API secret (if set) | Re-runs `verify_database_schema()` and resumes unblocked jobs |
| `GET /api/profiles` | Schema: `luna_profiles` | Lists Gmail/Telegram profiles & auto-migrates legacy `token.json` |
| `POST /api/profiles/activate` | Schema guard | Switches active profile for `gmail` or `telegram` |
| `POST /api/profiles/gmail/add` | Schema guard | Opens local Google OAuth flow and saves/activates Gmail profile |
| `DELETE /api/profiles/{platform}/{account_key}` | Local-only for `telegram` | Removes profile; logs out Telegram session and deletes local files |
| `POST /api/telegram/auth/start` | Local-only + Rate-limit | Starts phone auth flow; returns masked phone & `sent.type`/`next_type` hints |
| `POST /api/telegram/auth/resend` | Local-only + Rate-limit | Triggers `ResendCodeRequest` and updates delivery hints |
| `POST /api/telegram/auth/verify-code` | Local-only + Rate-limit | Verifies login code; returns `PASSWORD_REQUIRED` or `CONNECTED` |
| `POST /api/telegram/auth/verify-password` | Local-only + Rate-limit | Completes 2FA verification and starts live sync |
| `POST /api/telegram/auth/cancel` | Local-only | Cancels flow, sends best-effort `CancelCodeRequest`, cleans temp session |
| `POST /api/telegram/auth/qr/start` | Local-only + Rate-limit | Starts `qr_login()`, returns `segno` SVG data URI |
| `GET /api/telegram/auth/qr/status/{flow_id}` | Local-only | Polls QR scan state (`QR_PENDING`, `EXPIRED`, `PASSWORD_REQUIRED`, `CONNECTED`) |
| `POST /api/telegram/auth/qr/refresh` | Local-only + Rate-limit | Regenerates expired QR login token and SVG |
| `POST /api/triage/gmail` | Schema guard | Classifies unread Gmail inbox emails (`limit`, `account_key`) |
| `POST /api/scan/gmail/historical` | Schema guard | Resumable metadata-first scan (`batch_size`, `folder`, `account_key`) |
| `POST /api/classify/gmail` | Schema guard | Classifies pending Gmail metadata rows (`batch_size`, `account_key`) |
| `GET /api/scan/status` | Schema guard | Latest `scan_jobs` progress scoped by `account_key` & `folder` |
| `POST /api/cleanup/decision` | Schema guard | Applies `APPROVE` (trash), `REJECT`, or `KEEP` (blocks `SENT` & `PENDING`) |
| `POST /api/cleanup/restore` | Schema guard | Untrashes message from Gmail Trash and sets `keep_permanent=True` |
| `GET /api/stats` | Schema guard | Returns `messages`, `scan_jobs`, group/folder/category & Telegram dialog stats |
| `GET /api/telegram/entities` | Schema guard | Returns persisted `telegram_dialogs` uncapped (`refresh`, `limit`, `account_key`) |
| `POST /api/telegram/sync` | Schema guard | Syncs all dialogs (including archived) into `telegram_dialogs` |
| `POST /api/telegram/dialogs/{dialog_id}/suggestion` | Schema guard | Saves `user_override` suggestion (`Keep`/`Review`/`Leave`; rejects `Leave` on `Person`) |
| `POST /api/telegram/bulk-leave` | Schema guard | Leaves non-`Person` Telegram dialogs with `0.35s` pacing; returns `succeeded`/`failed` |
| `POST /api/triage/telegram` | Schema guard | Classifies unread Telegram dialogs and stages commercial/spam items in `approval_queue` |
| `POST /api/approvals/decide` | Schema guard | Resolves `approval_queue` (`EXIT_GROUP` leaves dialog on `APPROVE`) |
| `POST /api/settings/cleanup` | Schema guard | Updates `luna_settings` `id=1` (`auto_cleanup_enabled`, `commercial_retention_days`) |
| `GET /api/scheduler/status` | Schema guard | Reports APScheduler state, next run times, paused jobs, and Telegram readiness |
| `POST /api/scheduler/run-cleanup-now` | — | Manually executes the commercial cleanup sweep |
| `POST /api/chat/ask` | Schema guard | Grounded Dual-AI Q&A scoped by `platform`, `account_key` / `account_keys` |

---

## 10. Database Design

```mermaid
erDiagram
    luna_profiles {
        uuid id PK
        text platform
        text account_key UK
        text display_name
        text token_ref
        boolean is_active
        text history_id
        text sync_status
    }
    scan_jobs {
        uuid id PK
        text platform
        text account_key
        text folder
        text next_page_token
        text history_id
        text status
        int total_processed
        int total_classified
    }
    messages {
        uuid id PK
        text platform
        text account_key
        text external_id
        text folder
        text classification_status
        text category
        text subcategory
        text deletion_status
        boolean keep_permanent
        boolean deletion_eligible
    }
    telegram_dialogs {
        uuid id PK
        text account_key
        bigint dialog_id
        text display_type
        text topic
        text suggestion
        boolean user_override
        boolean is_archived
        int unread_count
    }
    reminders {
        uuid id PK
        uuid message_id FK
        timestamptz remind_at
        text status
        int reminder_count
    }
    approval_queue {
        uuid id PK
        text platform
        text account_key
        text target_id
        text proposed_action
        text status
    }
    audit_logs {
        uuid id PK
        text platform
        text account_key
        uuid message_id FK
        text action_type
        boolean was_overridden
    }
    luna_settings {
        int id PK
        boolean auto_cleanup_enabled
        int commercial_retention_days
        text active_gmail_email
        text active_telegram_handle
    }

    messages ||--o{ reminders : "triggers"
    messages ||--o{ audit_logs : "logged_in"
```

- **Security on `telegram_dialogs`:** [002_luna_schema_sync.sql](file:///e:/LUNA/backend/migrations/002_luna_schema_sync.sql) revokes `anon` and `authenticated` privileges on `telegram_dialogs`, granting access exclusively to `service_role`. Frontend reads Telegram dialogs strictly through FastAPI (`/api/telegram/entities`).
- **Database Check Constraints:** `messages.deletion_status` permits `'NONE' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'TRASHED' | 'RESTORED'` (keeping a message permanently stores `deletion_status='REJECTED'` + `keep_permanent=True`, rendered as `KEPT` in the UI).

---

## 11. Sync, Background Jobs & Classification

### Gmail 7-Category Taxonomy & UI Grouping
- **Needs attention:** `IMPORTANT` (Internships & Jobs, Interview & Assessments, Results & Selection, Deadlines & Applications, College & Academics, Action Required, Financial & Payment Alerts), `PERSONAL` (Friends & Family, College Communication, Personal Conversations)
- **Records:** `TRANSACTIONS` (Receipts & Invoices, Bank & UPI Alerts, Orders & Deliveries, Bookings & Reservations)
- **Can clean up:** `NEWSLETTERS`, `COMMERCIAL`, `LOW_PRIORITY`, `SPAM_SUSPICIOUS`

### 90-Day Commercial Cleanup Safety Lifecycle
1. Synced metadata starts as `PENDING` (unclassified); `SENT` and `PENDING` mail can **never** be marked `deletion_eligible` or trashed.
2. Only `COMMERCIAL` emails with `confidence >= 0.80` and `action_required = false` enter `PENDING_REVIEW`.
3. APScheduler emits Day 30, Day 60, and Day 85 audit reminders (`CLEANUP_REMINDER_DAY_*`).
4. `_run_commercial_cleanup_sync()` **only** trashes emails that the user explicitly moved to `APPROVED` (`deletion_status == "APPROVED"`), verified `CLASSIFIED`, and not in `SENT` — calling `messages().trash()` (recoverable in Gmail Trash for 30 more days) rather than permanent deletion.

### Background APScheduler Jobs (`scheduler.py`)

| Job ID | Schedule | Purpose |
| --- | --- | --- |
| `poll_new_emails` | Every 10 minutes | Triages up to 10 unread Gmail Inbox emails for the active Gmail profile |
| `poll_telegram_safe` | Every 15 minutes | Safely skips if session/credentials are missing; otherwise triages unread Telegram dialogs |
| `check_reminders` | Every 30 minutes | Marks due `ACTIVE` reminders as `SENT` and records `SENT_REMINDER` |
| `run_commercial_cleanup_cycle` | Daily at 09:00 | Advances Day 30/60/85 warnings and trashes user-`APPROVED` past-retention commercial mail |
| `cleanup_expired_telegram_auth_flows` | Every 1 minute | Disconnects unfinished Telegram sign-in flows older than 5 minutes and deletes temp session files |

---

## 12. Security Model

- **Local-Only Auth Routes:** LUNA does not yet have user authentication (`VITE_LUNA_API_KEY` is embedded in client JavaScript and only acts as an optional lightweight header when `LUNA_API_SECRET` is set). Therefore, all `/api/telegram/auth/*` routes and Telegram `DELETE /api/profiles/telegram/*` calls reject non-loopback hosts and proxied `X-Forwarded-For` / `Forwarded` headers with HTTP `403`.
- **No Credential Exposure:** Login codes, 2FA passwords, `phone_code_hash`, and session bytes are never logged, persisted to Supabase, returned in API payloads, or stored in `localStorage`/`sessionStorage`. Phone numbers are masked via `_mask_phone()` in logs and API responses.
- **Rate Limiting:** Auth endpoints enforce sliding-window per-client throttling (`20` requests / `60s`), `30s` resend cooldown, and a `5`-attempt cap per flow before destroying the temporary flow.
- **Prompt Injection Defense:** Classifier and Chat prompts isolate external untrusted content inside `<untrusted_email>` and `<untrusted_messages>` XML boundaries.
- **Supabase Anon Key Note:** Frontend reads `messages`, `approval_queue`, `audit_logs`, and `luna_settings` using `VITE_SUPABASE_ANON_KEY`. Production Supabase RLS policy strictness is **unverified** and assumes trusted single-user local usage.

---

## 13. Troubleshooting

- **Login code doesn't arrive during Telegram sign-in:**
  - Read the inline delivery notice shown right after clicking **Send code**: Telegram usually sends codes **inside your existing Telegram app** (from the official `Telegram` service chat) rather than by SMS (`SentCodeTypeApp`).
  - If an SMS/Call fallback is available (`sent.next_type`), wait for the 30s countdown and click **Resend code** (triggers `ResendCodeRequest`).
  - If Telegram returns `SentCodeTypeSetUpEmailRequired`, `FragmentSms`, or `FirebaseSms`, LUNA displays an explanation and recommends switching to the **Sign in with QR** tab.
  - Ensure your phone number includes the leading `+` and country code, and that the account already exists (LUNA cannot register new Telegram accounts).
- **`410 Sign-in session expired, was cancelled, or backend reloaded`:**
  - In-memory auth flows (`_AUTH_FLOWS`) expire after 5 minutes or reset if `uvicorn --reload` restarts the server mid-login. Run Uvicorn without `--reload` when signing in and retry.
- **`503 QR rendering requires 'segno'`:**
  - Run `.\backend\.venv\Scripts\pip.exe install segno==1.6.1` inside `E:\LUNA`.
- **`503 schema_incomplete`:**
  - Run [002_luna_schema_sync.sql](file:///e:/LUNA/backend/migrations/002_luna_schema_sync.sql) in the Supabase SQL Editor, then click refresh or call `POST /api/system/schema/recheck`.
- **`401 Invalid or missing X-LUNA-API-KEY`:**
  - Verify `VITE_LUNA_API_KEY` in `frontend/.env` matches `LUNA_API_SECRET` in `backend/.env` (or leave both blank locally).
- **`401 Telegram session expired or was logged out`:**
  - Open **Settings → Telegram accounts** and click **Reconnect** on that profile.

---

## 14. Limitations, Unverified Items & Roadmap

### Current Limitations & Unverified Runtime Areas
- **Unverified with live external services:** End-to-end execution against real Google OAuth, real Gmail mailboxes, live Telegram servers (phone code delivery, real QR scanning, 2FA SRP password check, real `log_out()`), live Gemini/Groq API latency & classification accuracy, Supabase Realtime replication, and Supabase RLS policy enforcement remain **unverified** in this environment.
- **No multi-user auth:** Intended for single-user local execution (`localhost` / `127.0.0.1`).
- **In-memory flow & rate-limit state:** Single-worker Uvicorn process required so `_AUTH_FLOWS` and `_LIVE_CLIENTS` stay consistent across requests.
- **Sync cadence:** Uses APScheduler polling (`10m` Gmail / `15m` Telegram) plus manual **Sync** actions rather than continuous push listeners (`Part C`).

### Roadmap
- [x] Scaffold, Supabase schema sync & Startup Schema Guard (`Part A`)
- [x] Multi-profile Gmail & Telegram isolation, uncapped dialog sync, safety rules & Settings UX (`Part B`)
- [x] In-app Telegram sign-in (Phone + `sent.type`/`next_type` + QR + 2FA) & single consolidated `README.md` (`Part B` + `Part C`)
- [ ] Fast Live Sync: Gmail incremental `users.history.list` + long-lived Telethon update event handlers
- [ ] Live 50-message accuracy & latency benchmark with real user accounts

#### Benchmark Metrics _(Placeholder — Unverified)_

| Metric | Target | Measured | Notes |
| --- | --- | --- | --- |
| Heuristic Pre-Filter Coverage | ≥ 30% | _Unverified_ | Zero-LLM-token fast path |
| 7-Category Classification Accuracy | ≥ 94% | _Unverified_ | Pending labeled benchmark run |
| False-Positive Commercial Trash Rate | 0% | _Unverified_ | Enforced via `CLASSIFIED`, non-`SENT`, & explicit `APPROVED` guard |
