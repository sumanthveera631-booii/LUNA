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

- **Frontend:** React + Vite (**JavaScript `.jsx` only**, no TypeScript), Tailwind CSS v4, Motion (`motion/react`), Lucide icons — built on a handcrafted editorial warm dark-ink design system (`#111110` canvas, `#181816` surface, `#272624` hairlines, `#D96B43` terracotta, `#6E9E75` sage).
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

### Telegram Userbot Setup (Telethon)

1. Obtain your `api_id` and `api_hash` from [my.telegram.org](https://my.telegram.org) and add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to `backend/.env`.
2. Run a one-time interactive login from `backend/` to generate `luna_telegram.session` (which remains gitignored via `*.session`):

```bash
python -m app.connectors.telegram_client
```

3. **Two-Step Safety Rule:** Noisy or commercial Telegram groups are **never auto-exited**. They are staged in Supabase `approval_queue` (`status="PENDING"`), and `client.delete_dialog()` runs only after explicit `APPROVE` confirmation via `POST /api/approvals/decide`.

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

- **Dark Mode (OLED Black + Purple):** Pure `#000000` canvas, `#0A0A0A`–`#171323` surfaces, high-contrast `#F5F3FF` / `#C4BDD4` typography, and `#8B5CF6` / `#A78BFA` violet accents across all badges, borders, and telemetry indicators.
- **Light Mode (Minimal Neutral + Blue):** Soft neutral `#F2F2F2` canvas with crisp `#FFFFFF` cards, high-contrast `#111111` typography, `#0F0F0F` primary actions, and `#2563EB` blue highlights.
- **Circular Spreading Paint Reveal:** Theme switching captures the toggle button center coordinates and animates a `750ms` `cubic-bezier(0.22, 1, 0.36, 1)` circular `clip-path` via the View Transitions API (`document.startViewTransition`) with a Web Animations API overlay fallback and full `prefers-reduced-motion` support.
- **Neumorphic Depth & Text Highlight Effects:** LUNA uses borderless Neumorphic surfaces differentiated solely by paired soft shadows (`.neu-card`, `.neu-inset`, `.neu-button`, `.neu-chip`, `.neu-progress`), smooth delayed card lifts (`320ms`, `60ms` delay), and subtle scale-up `.text-highlight` hovers across both themes while preserving keyboard focus rings and reduced-motion preferences.
- **Dual-AI Chat Drawer:** A global bottom-right launcher opens a half-page slide-over drawer (`ChatDrawer`) backed by `POST /api/chat/ask`. Queries run grounded citation search over indexed Gmail and Telegram messages in Supabase via `ai_router.py`, automatically failing over between **Google Gemini** and **Groq (`openai/gpt-oss-120b`)** on rate limits, timeouts, or API errors.
- **Direct Gmail Deep-Links:** Every Gmail message card, detail drawer header, and `ChatDrawer` source citation opens that exact email in Gmail in a new tab (`https://mail.google.com/mail/u/?authuser=<email>#all/<external_id>`) scoped to the currently active Gmail profile.
- **Instagram-Style Multi-Profile Switcher & Global Gmail / Telegram Workspace Toggle:** A global header `PlatformToggle` (`Gmail` | `Telegram`) paired with `ProfileSwitcher` (`backend/profiles/gmail/token_*.json`, `backend/profiles/telegram/tg_*.session` in `luna_profiles`) instantly isolates Overview, Inbox, Cleanup/Approvals, Telegram Control, Audit Log, and Ask LUNA Chat to the active platform and profile.
- **Smart Telegram Categorization & Multi-Select Bulk Leave:** `TelegramControl` classifies all contacts, groups, channels, and bots via `classify_telegram_entity()` (`Movies & Media`, `Bots`, `Shopping Deals`, `Facts & Learning`, `Trading / Spam`, `Auto-Added / Unnecessary`, `Contacts / Other`), surfaces `Select All Unnecessary`, and leaves selected dialogs safely via `POST /api/telegram/bulk-leave` (`0.35s` rate-limit pacing + `TG_BULK_LEAVE` audit entry).

### Profile & Core API Endpoints

- `GET /api/profiles`, `POST /api/profiles/activate`, `POST /api/profiles/gmail/add`, `DELETE /api/profiles/{platform}/{account_key}`
- `GET /api/stats?platform=...&account_key=...` — category counts and cleanup metrics isolated to active platform + profile
- `GET /api/telegram/entities` & `POST /api/telegram/bulk-leave` — smart Telegram entity classification and rate-limited bulk dialog exit
- `POST /api/chat/ask` — grounded Dual-AI Q&A scoped by `platform`, `account_key` / `account_keys`
- `POST /api/triage/gmail`, `POST /api/scan/gmail/historical`, `POST /api/triage/telegram`, `POST /api/cleanup/decision`, `POST /api/cleanup/restore`, `POST /api/approvals/decide`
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
