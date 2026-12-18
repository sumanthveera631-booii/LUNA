import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.chat_assistant import answer_user_question
from app.config import CORS_ORIGINS, LUNA_API_SECRET
from app.connectors.gmail_client import (
    get_connected_gmail_profile,
    get_latest_scan_status,
    get_system_stats,
    handle_cleanup_decision,
    handle_cleanup_restore,
    run_historical_scan,
    switch_gmail_account,
    triage_unread_emails,
)
from app.connectors.telegram_client import (
    disconnect_telegram_account,
    execute_approval_decision,
    get_telegram_status,
    triage_telegram_dialogs,
)
from app.db.supabase_client import check_db_connection, supabase
from app.scheduler import (
    get_scheduler_status,
    run_commercial_cleanup_cycle,
    start_scheduler,
    stop_scheduler,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage APScheduler startup and shutdown across FastAPI lifespan."""
    start_scheduler()
    try:
        yield
    finally:
        stop_scheduler()


app = FastAPI(title="LUNA API", version="0.5.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def verify_api_secret(request: Request, call_next):
    """Enforce X-LUNA-API-KEY on /api/* endpoints when LUNA_API_SECRET is configured."""
    if (
        LUNA_API_SECRET
        and request.method != "OPTIONS"
        and request.url.path.startswith("/api/")
    ):
        provided = request.headers.get("X-LUNA-API-KEY", "")
        if provided != LUNA_API_SECRET:
            return JSONResponse(
                status_code=401,
                content={"detail": "Invalid or missing X-LUNA-API-KEY header."},
            )
    return await call_next(request)


class CleanupDecisionRequest(BaseModel):
    message_id: str
    action: Literal["APPROVE", "REJECT", "KEEP"]


class CleanupRestoreRequest(BaseModel):
    message_id: str


class ApprovalDecisionRequest(BaseModel):
    approval_id: str
    action: Literal["APPROVE", "REJECT"]


class CleanupSettingsRequest(BaseModel):
    auto_cleanup_enabled: bool
    commercial_retention_days: int = Field(ge=1)


class ChatAskRequest(BaseModel):
    question: str
    platform: Literal["all", "gmail", "telegram"] = "all"
    provider: Literal["auto", "gemini", "groq"] = "auto"


class SaveGmailEmailRequest(BaseModel):
    email: str


@app.get("/health")
def health_check():
    """Return service health and database connectivity status."""
    return {
        "status": "ok",
        "service": "LUNA",
        "db_connected": check_db_connection(),
    }


@app.post("/api/triage/gmail")
def trigger_gmail_triage(limit: int = 10):
    """Classify unread Gmail messages without altering read or inbox state."""
    try:
        return triage_unread_emails(max_results=limit)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/scan/gmail/historical")
def trigger_historical_scan(batch_size: int = 25):
    """Run or resume a paginated historical scan over Gmail INBOX."""
    try:
        return run_historical_scan(batch_size=batch_size)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/scan/status")
def scan_status():
    """Return the latest Gmail scan_jobs progress record."""
    try:
        latest = get_latest_scan_status()
        if latest is None:
            return {"status": "IDLE", "message": "No scan jobs found."}
        return latest
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/cleanup/decision")
def cleanup_decision(payload: CleanupDecisionRequest):
    """Approve, reject, or permanently keep a deletion-eligible message."""
    try:
        return handle_cleanup_decision(payload.message_id, payload.action)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/cleanup/restore")
def cleanup_restore(payload: CleanupRestoreRequest):
    """Restore a trashed message from Gmail Trash and mark it kept."""
    try:
        return handle_cleanup_restore(payload.message_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/stats")
def stats():
    """Return category counts, cleanup queue metrics, and scan failure stats."""
    try:
        return get_system_stats()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/triage/telegram")
async def trigger_telegram_triage(limit: int = 15):
    """Fetch unread Telegram dialogs, classify them, and stage approval proposals."""
    try:
        return await triage_telegram_dialogs(limit=limit)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/approvals/decide")
async def decide_approval(payload: ApprovalDecisionRequest):
    """Approve or reject a staged item in approval_queue."""
    try:
        return await execute_approval_decision(payload.approval_id, payload.action)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/settings/cleanup")
def update_cleanup_settings(payload: CleanupSettingsRequest):
    """Update auto-cleanup settings (row id=1) and record audit trail."""
    if supabase is None:
        raise HTTPException(status_code=500, detail="Supabase client is not configured.")
    if payload.commercial_retention_days < 1:
        raise HTTPException(
            status_code=400, detail="commercial_retention_days must be >= 1."
        )

    try:
        now_iso = datetime.now(timezone.utc).isoformat()
        res = (
            supabase.table("luna_settings")
            .upsert(
                {
                    "id": 1,
                    "auto_cleanup_enabled": payload.auto_cleanup_enabled,
                    "commercial_retention_days": payload.commercial_retention_days,
                    "updated_at": now_iso,
                }
            )
            .execute()
        )
        updated = res.data[0] if res.data else {
            "id": 1,
            "auto_cleanup_enabled": payload.auto_cleanup_enabled,
            "commercial_retention_days": payload.commercial_retention_days,
            "updated_at": now_iso,
        }

        supabase.table("audit_logs").insert(
            {
                "platform": "system",
                "action_type": "UPDATED_CLEANUP_SETTINGS",
                "action": "UPDATED_CLEANUP_SETTINGS",
                "target_summary": "Commercial cleanup settings",
                "reasoning": (
                    f"auto_cleanup_enabled={payload.auto_cleanup_enabled}, "
                    f"commercial_retention_days={payload.commercial_retention_days}"
                ),
                "was_overridden": False,
                "details": updated,
            }
        ).execute()

        return updated
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/scheduler/status")
def scheduler_status():
    """Return registered APScheduler jobs and Telegram polling status."""
    return get_scheduler_status()


@app.post("/api/scheduler/run-cleanup-now")
async def run_cleanup_now():
    """Manually trigger the 30/60/85/90-day commercial cleanup sweep."""
    try:
        return await run_commercial_cleanup_cycle()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/chat/ask")
async def ask_luna_chat(payload: ChatAskRequest):
    """Answer natural-language questions over stored Gmail & Telegram messages."""
    try:
        preferred = None if payload.provider == "auto" else payload.provider
        return await asyncio.to_thread(
            answer_user_question,
            payload.question,
            payload.platform,
            preferred,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/accounts/status")
def accounts_status():
    """Return connected Gmail profile, Telegram session status, and settings."""
    if supabase is None:
        raise HTTPException(status_code=500, detail="Supabase client is not configured.")
    try:
        settings_res = (
            supabase.table("luna_settings")
            .select("*")
            .eq("id", 1)
            .limit(1)
            .execute()
        )
        return {
            "gmail": get_connected_gmail_profile(),
            "telegram": get_telegram_status(),
            "settings": settings_res.data[0] if settings_res.data else {},
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/accounts/gmail/switch")
async def accounts_gmail_switch():
    """Clear token.json and launch OAuth flow for a different Gmail account."""
    try:
        return await asyncio.to_thread(switch_gmail_account)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/accounts/gmail/save-email")
def accounts_gmail_save_email(payload: SaveGmailEmailRequest):
    """Manually update active_gmail_email in luna_settings for ?authuser= links."""
    if supabase is None:
        raise HTTPException(status_code=500, detail="Supabase client is not configured.")
    clean_email = payload.email.strip()
    if not clean_email or "@" not in clean_email:
        raise HTTPException(status_code=400, detail="Valid email address is required.")

    try:
        now_iso = datetime.now(timezone.utc).isoformat()
        res = (
            supabase.table("luna_settings")
            .upsert(
                {
                    "id": 1,
                    "active_gmail_email": clean_email,
                    "updated_at": now_iso,
                }
            )
            .execute()
        )
        updated = res.data[0] if res.data else {
            "id": 1,
            "active_gmail_email": clean_email,
            "updated_at": now_iso,
        }
        supabase.table("audit_logs").insert(
            {
                "platform": "gmail",
                "action_type": "UPDATED_ACTIVE_GMAIL_EMAIL",
                "action": "UPDATED_ACTIVE_GMAIL_EMAIL",
                "target_summary": clean_email,
                "reasoning": "Updated active_gmail_email for Gmail ?authuser= deep-links.",
                "was_overridden": False,
                "details": {"active_gmail_email": clean_email},
            }
        ).execute()
        return updated
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/accounts/telegram/disconnect")
def accounts_telegram_disconnect():
    """Disconnect the local Telegram session and clear handle in settings."""
    try:
        return disconnect_telegram_account()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
