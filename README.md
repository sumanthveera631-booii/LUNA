# LUNA — Liaison for Unified Notifications & Assistance

> **AI-powered Gmail & Telegram communication triage, historical Inbox scanner, and permission-based cleanup system.**

<!-- Demo Placeholder -->
> **Demo:** _[Demo GIF / walkthrough recording coming soon]_

---

## 1. Project Overview

**LUNA** unifies high-signal communication from **Gmail** and **Telegram** into a calm, editorial command center. Instead of letting internships, interview invitations, deadlines, and personal messages drown in promotional clutter, LUNA combines deterministic heuristics with structured Gemini reasoning to:

- **Triage incoming & historical messages** into a 7-category hierarchical taxonomy while preserving original read/unread states and Inbox placement.
- **Resume-safe historical scanning** via checkpointed Gmail pagination (`scan_jobs`), ensuring large inboxes can be indexed reliably without duplicate work.
- **Human-in-the-loop commercial cleanup** with a 90-day retention & reminder lifecycle—never permanently deleting email directly.
- **Full auditability** through Supabase `audit_logs` tracking every classification, label, reminder, approval, and restore action.

---

## 2. 7-Category Hierarchical Classification Structure

| Primary Category | Subcategories | Telegram Equivalent | Automated Action |
| --- | --- | --- | --- |
| **`IMPORTANT`** | Internships & Jobs, Interview & Assessments, Results & Selection, Deadlines & Applications, College & Academics, Action Required, Financial & Payment Alerts | Direct DMs, Placement / Academic Groups, Urgent Mentions | Apply nested Gmail label (`IMPORTANT/<Subcategory>`), star `HIGH` priority items, create action/deadline reminder, log to `audit_logs`. |
| **`COMMERCIAL`** | Advertisements, Promotional Offers, Marketing Campaigns, Product Promotions | Brand Channels, Promo Bots, Deal Broadcasts | Apply `COMMERCIAL/<Subcategory>`; if `confidence >= 0.80` and non-actionable, queue for 90-day review (`PENDING_REVIEW`). |
| **`NEWSLETTERS`** | Technology & AI, Developer Updates, Career Updates, Educational Content | Tech Channels, Digest Feeds | Apply `NEWSLETTERS/<Subcategory>` (plus `secondary_labels` e.g. `IMPORTANT/Deadlines & Applications` if time-sensitive). |
| **`PERSONAL`** | Friends & Family, College Communication, Personal Conversations | 1-on-1 Chats, Small Friend/Peer Groups | Apply `PERSONAL/<Subcategory>` and preserve untouched in Inbox. |
| **`TRANSACTIONS`** | Receipts & Invoices, Bank & UPI Alerts, Orders & Deliveries, Bookings & Reservations | Payment Alerts, OTP & Order Bots | Apply `TRANSACTIONS/<Subcategory>` and retain permanently for financial records (`deletion_eligible = false`). |
| **`LOW_PRIORITY`** | Social Notifications, Automated Notifications, Community Updates | Muted Community / Noise Groups | Apply `LOW_PRIORITY/<Subcategory>` for low-urgency batch review. |
| **`SPAM_SUSPICIOUS`** | Suspected Phishing, Suspicious Attachments, Unwanted Spam | Scam / Unknown Broadcasts | Apply `SPAM_SUSPICIOUS/<Subcategory>` (never triggered by promotional copy alone); isolate for user inspection. |

---

## 3. 90-Day Commercial Cleanup Lifecycle

LUNA enforces a strict **non-destructive, permission-based cleanup policy** (`gmail.modify` scope only—`messages().delete()` is never called):

1. **Day 0:** Email classified as `COMMERCIAL` (`confidence >= 0.80`, `action_required = false`) is flagged `PENDING_REVIEW`, scheduled for `now + 90 days`, and surfaced in the approval queue.
2. **Day 30:** First pending-deletion reminder issued for unreviewed items.
3. **Day 60:** Second reminder issued to confirm whether the sender/message should be kept or trashed.
4. **Day 85:** Final warning before scheduled cleanup.
5. **Day 90:** Eligible, unapproved emails (unless marked `KEEP` / `REJECT`) are moved to **Gmail Trash** (`messages().trash()`)—never permanently deleted directly.

> **120-Day Total Safety Window:** Under Google's Gmail Trash policy, trashed emails remain recoverable in **Gmail Trash for an additional 30 days** before Google permanently purges them, giving users **120 total days of safety** (and one-click restore via LUNA).

---

## 4. Tech Stack & Free-Tier Architecture

- **Frontend:** React + Vite (**JavaScript `.jsx` only**, no TypeScript), Tailwind CSS v4, Motion (`motion/react`), Lucide icons — built with `Plus Jakarta Sans` + `JetBrains Mono` typography, OLED Dark (`#000000` + `#8B5CF6`) and Soft Light (`#F2F2F2` + `#2563EB`) themes, borderless Neumorphism, an in-house SWR data store, `Ctrl+K` Command Palette, and 5-second Undo safety controls.
- **Backend:** Python FastAPI, APScheduler (scheduled polling & reminder sweeps), Google Gemini API (`google-genai` structured JSON output), Gmail API (`https://www.googleapis.com/auth/gmail.modify` non-destructive scope), and Telethon (Telegram connector).
- **Database:** Supabase PostgreSQL with Realtime subscriptions, `messages`, `reminders`, `scan_jobs`, `luna_settings`, `approval_queue`, and `audit_logs`.

---

## 5. Google Gmail API & Optional Pub/Sub Notes

- **Standard Tier Quota (Free):** `1,200,000` quota units/min/project and `6,000` quota units/min/user.
- **Local / Simple Mode:** Uses **APScheduler** polling every **10 minutes** for low-overhead single-user operation without cloud webhook setup.
- **Optional Real-Time Push (Google Cloud Pub/Sub):**
  1. Grant the **Pub/Sub Publisher** role to `gmail-api-push@system.gserviceaccount.com` on your Pub/Sub topic.
  2. Call `users.watch()` targeting `INBOX` to stream mailbox change notifications.
  3. Renew the watch **at least every 7 days** (daily cron renewal recommended).
  4. Fetch incremental mailbox diffs using `users.history.list` from the stored `historyId`.

---

## 6. Quick Setup

### Prerequisites
- Python 3.12+
- Node.js 20+
- Supabase project, Google Cloud OAuth2 `credentials.json` (Gmail API enabled), and a Gemini API key

### Backend Setup

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
# Populate SUPABASE_URL, SUPABASE_SERVICE_KEY, GEMINI_API_KEY, and GEMINI_MODEL in backend/.env
# Place Google OAuth credentials.json inside backend/

uvicorn app.main:app --reload --port 8000
```

### Frontend Setup

```bash
cd frontend
npm install
cp .env.example .env
# Populate VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, and VITE_API_URL in frontend/.env

npm run dev
```

### Telegram Setup (Telethon)

1. Obtain your `api_id` and `api_hash` from [my.telegram.org](https://my.telegram.org) and add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to `backend/.env`.
2. Sign in directly from **Settings → Telegram accounts → Add Telegram account** (phone number with country code, in-app login code, optional 2FA password, with Resend countdown & Change number). Reconnects and confirmed removals (which attempt `log_out()` and delete local session files) are also handled in Settings.
   - *(Optional headless fallback: `python -m app.connectors.telegram_client` inside `backend/`.)*
3. **Local-Only Security Boundary:** Because LUNA does not yet enforce user login (`VITE_LUNA_API_KEY` in browser JS is not user authentication), `/api/telegram/auth/*` and Telegram session logout/delete routes only accept direct `localhost` / `127.0.0.1` / `::1` requests and enforce sliding-window rate limits without storing codes, passwords, or full phone numbers.
4. **Two-Step Safety Rule:** Noisy or commercial Telegram groups are **never auto-exited**. They are staged in Supabase `approval_queue` (`status="PENDING"`), and `client.delete_dialog()` runs only after explicit `APPROVE` confirmation via `POST /api/approvals/decide`.

### Background Scheduler & Safe Telegram Skip

LUNA runs an embedded `AsyncIOScheduler` inside FastAPI's `lifespan` with 4 background jobs:

| Job ID | Schedule | Purpose |
| --- | --- | --- |
| `poll_new_emails` | Every 10 minutes | Polls unread Gmail Inbox messages via `triage_unread_emails()` |
| `poll_telegram_safe` | Every 15 minutes | Checks for `luna_telegram.session` + credentials; skips quietly until authorized |
| `check_reminders` | Every 30 minutes | Marks due `ACTIVE` reminders as `SENT` and logs `SENT_REMINDER` |
| `run_commercial_cleanup_cycle` | Daily at 09:00 | Executes the 30/60/85-day warnings and 90-day Gmail Trash sweep |

> **Zero-Block Operation:** Gmail polling, deadline reminders, and the 90-day commercial cleanup run continuously even before the one-time Telegram session login is completed.

### UI & Dual-Theme System

- **Typography & Design System:** Uses `Plus Jakarta Sans` (`500–800`) for UI and `JetBrains Mono` (`tabular-nums`) for counts, badges, IDs, timestamps, and `.kbd` shortcut hints.
- **Dark Mode (OLED Black + Purple):** Pure `#000000` canvas, `#0A0A0A`–`#171323` surface separation with subtle inset rim highlights, high-contrast `#F5F3FF` / `#C4BDD4` typography, and `#8B5CF6` / `#A78BFA` violet accents.
- **Light Mode (Minimal Neutral + Blue):** Soft neutral `#F2F2F2` canvas with crisp `#FFFFFF` cards, `#111111` typography, `#0F0F0F` primary actions, and `#2563EB` blue highlights.
- **Circular Spreading Paint Reveal:** Theme switching captures the toggle button center coordinates and animates a `750ms` `cubic-bezier(0.22, 1, 0.36, 1)` circular `clip-path` via the View Transitions API (`document.startViewTransition`) with a Web Animations API overlay fallback and full `prefers-reduced-motion` support (`MotionConfig reducedMotion="user"`).
- **Responsive Navigation & Command Palette:** `< 768px` uses a slide-over drawer with focus trap and Back-button support (no bottom tab bar), `768–1023px` uses a collapsed icon rail, and `>= 1024px` renders the full sidebar with live `/health` pulse status, platform-scoped counts, and `Ctrl+K` / `⌘K` Command Palette (`J`/`K`/`Enter` in lists).
- **Optimistic 5s Undo & Safety Guards:** Destructive or cleanup mutations open a bottom-center 5-second Undo toast (with explicit confirmation dialogs before Telegram Leave or profile removal, background cancellation if the app leaves foreground, and per-item rollback on partial failure).
- **Dual-AI Chat Drawer:** A global bottom-right launcher (or Command Palette action) opens a half-page drawer on desktop / full-screen sheet on mobile (`ChatDrawer`) backed by `POST /api/chat/ask` with grounded citations and automatic failover between **Google Gemini** and **Groq (`openai/gpt-oss-120b`)**.
- **Direct Gmail Deep-Links:** Gmail cards, detail sheets, and `ChatDrawer` citations open directly in the active profile's Gmail inbox (`https://mail.google.com/mail/u/?authuser=<email>#all/<external_id>`).
- **Multi-Profile Isolation & Global Workspace Toggle:** `PlatformToggle` (`Gmail` | `Telegram`) paired with `Settings` account management (`backend/profiles/gmail/token_*.json`, `backend/profiles/telegram/tg_*.session` in `luna_profiles`) and `LunaDataContext` SWR cache isolates stats, scan progress (`scan_jobs.account_key`), mail folders, Telegram Chats, approvals, audit logs, and chat per platform and profile.
- **In-App Telegram Sign-In & Live Sync:** `TelegramAuthModal` in Settings connects new or expired Telegram accounts via local-only `/api/telegram/auth/{start,resend,verify-code,verify-password,cancel}` routes (with 5-minute temp flow expiry, rate limiting, masked phone logs, and live client activation without restarting the backend).
- **Smart Telegram Classification & Multi-Select Bulk Leave:** `TelegramControl` (`Chats`) classifies contacts, groups, channels, and bots uncapped (including archived dialogs) by type (`Group`, `Channel`, `Bot`, `Person`), topic, and suggestion (`Keep`, `Review`, `Leave` — never `Leave` for `Person`), persists user overrides across resyncs, and confirms + queues `POST /api/telegram/bulk-leave` (`0.35s` rate-limit pacing) with partial failure restoration.

### Profile & Core API Endpoints

- `GET /api/profiles`, `POST /api/profiles/activate`, `POST /api/profiles/gmail/add`, `DELETE /api/profiles/{platform}/{account_key}`
- `POST /api/telegram/auth/start`, `POST /api/telegram/auth/resend`, `POST /api/telegram/auth/verify-code`, `POST /api/telegram/auth/verify-password`, `POST /api/telegram/auth/cancel` *(local-only, rate-limited)*
- `GET /api/stats?platform=...&account_key=...` — category counts, cleanup metrics, and profile-scoped `scan_jobs` status
- `GET /api/telegram/entities?account_key=...&refresh=...`, `POST /api/telegram/sync`, `POST /api/telegram/dialogs/{dialog_id}/suggestion`, `POST /api/telegram/bulk-leave` — uncapped Telegram dialog sync, persistent user overrides, and rate-limited bulk leave
- `POST /api/chat/ask` — grounded Dual-AI Q&A scoped by `platform`, `account_key` / `account_keys`
- `POST /api/triage/gmail`, `POST /api/scan/gmail/historical`, `POST /api/classify/gmail`, `GET /api/scan/status`, `POST /api/triage/telegram` (all accept optional `account_key`, returning `404` for unknown keys)
- `POST /api/cleanup/decision`, `POST /api/cleanup/restore`, `POST /api/approvals/decide`
- **Mobile PWA:** Configured via `frontend/public/manifest.json` (`display: "standalone"`). Open LUNA in Chrome/Edge or iOS Safari and choose **Add to Home Screen / Install App**.

---

## Phase Roadmap

- [x] **Phase 1:** Repository scaffold, FastAPI health service, Supabase client, and Editorial React/Vite UI shell
- [x] **Phase 2:** 7-category hierarchical Gemini classifier, heuristic pre-filter, checkpointed historical Gmail inbox scanner, and 90-day cleanup API endpoints
- [x] **Phase 3:** Telegram Userbot Connector (Telethon) mapped to the 7-category hierarchy + `approval_queue` staging
- [x] **Phase 4:** APScheduler background worker (Gmail 10m, safe Telegram 15m, Reminders 30m, 90-day commercial cleanup daily 09:00)
- [x] **Phase 5:** Dual-Theme OLED/Minimal React Dashboard & Mobile PWA (Overview, Inbox Explorer, Cleanup & Approvals, Realtime Audit Log, Settings)
- [x] **Phase 5.5:** Dual-AI Provider Router (Gemini + Groq `openai/gpt-oss-120b` failover) & Half-Page Slide-Over Chat Drawer
- [ ] **Phase 6:** End-to-end verification, benchmark evaluation, and deployment hardening

---

## Benchmark Metrics _(Placeholder)_

| Metric | Target | Measured | Notes |
| --- | --- | --- | --- |
| Heuristic Pre-Filter Coverage | ≥ 30% | _TBD_ | Zero-LLM-token fast path |
| 7-Category Classification Accuracy | ≥ 94% | _TBD_ | Evaluated on labeled inbox sample |
| False-Positive Commercial Trash Rate | 0% | _TBD_ | Enforced via `confidence >= 0.80` + human review |
| Median Classification Latency | < 800 ms | _TBD_ | `gemini-3.5-flash-lite` minimal thinking |
| Historical Scan Throughput | — | _TBD_ | Emails/minute within free-tier quota |
