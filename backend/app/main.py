import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.agent.chat_assistant import answer_user_question
from app.config import CORS_ORIGINS, LUNA_API_SECRET
from app.connectors.gmail_client import (
    add_or_reconnect_gmail_profile,
    classify_pending_gmail,
    get_latest_scan_status,
    get_system_stats,
    handle_cleanup_decision,
    handle_cleanup_restore,
    migrate_legacy_gmail_token,
    run_historical_scan,
    triage_unread_emails,
)
from app.connectors.profile_manager import (
    delete_profile,
    list_profiles,
    resolve_profile,
    set_active_profile,
)
from app.connectors.telegram_client import (
    TelegramAuthError,
    TelegramSessionExpiredError,
    bulk_leave_telegram_dialogs,
    cancel_telegram_auth,
    check_auth_rate_limit,
    cleanup_stale_pending_sessions,
    execute_approval_decision,
    get_telegram_qr_status,
    list_telegram_entities,
    refresh_telegram_qr_auth,
    remove_and_logout_telegram_profile,
    resend_telegram_auth_code,
    start_telegram_auth,
    start_telegram_qr_auth,
    stop_all_live_telegram_clients,
    sync_telegram_dialogs,
    triage_telegram_dialogs,
    update_telegram_dialog_suggestion,
    verify_telegram_auth_code,
    verify_telegram_auth_password,
)
from app.db.schema_guard import (
    MIGRATION_FILE,
    SchemaIncompleteError,
    get_schema_state,
    is_missing_schema_exception,
    require_schema,
    verify_database_schema,
)
from app.db.supabase_client import check_db_connection, supabase
from app.scheduler import (
    get_scheduler_status,
    run_commercial_cleanup_cycle,
    start_scheduler,
    stop_scheduler,
    sync_scheduler_schema_pause,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Verify database schema, clean orphaned temp auth sessions, and manage APScheduler."""
    await asyncio.to_thread(cleanup_stale_pending_sessions)
    schema_state = verify_database_schema()
    start_scheduler(paused_jobs=schema_state.get("affected_jobs", []))
    try:
        yield
    finally:
        await stop_all_live_telegram_clients()
        stop_scheduler()


app = FastAPI(title="LUNA API", version="0.6.0", lifespan=lifespan)


@app.exception_handler(TelegramAuthError)
async def telegram_auth_error_handler(request: Request, exc: TelegramAuthError):
    """Return structured, secret-free error details for Telegram sign-in steps."""
    headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after else None
    return JSONResponse(
        status_code=exc.status_code,
        headers=headers,
        content={
            "detail": exc.message,
            "error": exc.error_code,
            "retry_after": exc.retry_after,
        },
    )


@app.exception_handler(SchemaIncompleteError)
async def schema_incomplete_handler(request: Request, exc: SchemaIncompleteError):
    """Return a readable 503 whenever required tables or columns are missing."""
    return JSONResponse(
        status_code=503,
        content={
            "detail": str(exc),
            "error": "schema_incomplete",
            "missing": exc.missing,
            "migration_file": MIGRATION_FILE,
        },
    )


def _raise_endpoint_error(exc: Exception) -> None:
    if isinstance(exc, (SchemaIncompleteError, TelegramAuthError, HTTPException)):
        raise exc
    if is_missing_schema_exception(exc):
        raise SchemaIncompleteError([], str(exc)) from exc
    if isinstance(exc, TelegramSessionExpiredError):
        raise HTTPException(status_code=401, detail=str(exc)) from exc
    if isinstance(exc, LookupError):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, ValueError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    raise HTTPException(status_code=500, detail=str(exc)) from exc


_LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost", "testclient", "testserver"}


def _require_local_request(request: Request) -> str:
    """Block non-local requests to Telegram sign-in/logout routes (no user auth exists)."""
    if request.headers.get("x-forwarded-for") or request.headers.get("forwarded"):
        raise HTTPException(
            status_code=403,
            detail="Telegram sign-in routes are local-only and reject proxied requests.",
        )
    client_host = (request.client.host if request.client else "") or ""
    hostname = (request.url.hostname or "").lower()
    if client_host not in _LOCAL_HOSTS or hostname not in _LOCAL_HOSTS:
        raise HTTPException(
            status_code=403,
            detail=(
                "Telegram sign-in routes are local-only because LUNA has no user authentication. "
                "Open LUNA on localhost or 127.0.0.1."
            ),
        )
    return client_host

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
    account_key: str | None = None
    account_keys: list[str] | None = None


class ActivateProfileRequest(BaseModel):
    platform: Literal["gmail", "telegram"]
    account_key: str


class BulkLeaveRequest(BaseModel):
    dialog_ids: list[int]
    account_key: str | None = None


class TelegramSuggestionRequest(BaseModel):
    account_key: str | None = None
    suggestion: Literal["Keep", "Review", "Leave"]
    reason: str | None = None


class TelegramAuthStartRequest(BaseModel):
    phone: str
    reconnect_account_key: str | None = None


class TelegramAuthFlowRequest(BaseModel):
    flow_id: str


class TelegramAuthCodeRequest(BaseModel):
    flow_id: str
    code: str


class TelegramAuthPasswordRequest(BaseModel):
    flow_id: str
    password: str


class TelegramQrStartRequest(BaseModel):
    reconnect_account_key: str | None = None


@app.get("/health")
def health_check():
    """Return service health, database connectivity, and schema readiness status."""
    schema_state = get_schema_state()
    return {
        "status": "ok",
        "service": "LUNA",
        "db_connected": check_db_connection(),
        "schema_ready": schema_state.get("ready", True),
        "missing_schema": schema_state.get("missing", []),
    }


@app.post("/api/system/schema/recheck")
def recheck_schema():
    """Re-verify database schema and update paused scheduler jobs."""
    schema_state = verify_database_schema(force_log=True)
    sync_scheduler_schema_pause(schema_state.get("affected_jobs", []))
    return {
        "schema_ready": schema_state.get("ready", False),
        "missing_schema": schema_state.get("missing", []),
        "paused_jobs": schema_state.get("affected_jobs", []),
        "checked_at": schema_state.get("checked_at"),
    }


@app.get("/api/profiles")
def profiles_list():
    """List saved Gmail and Telegram profiles and auto-migrate legacy token.json."""
    require_schema("luna_profiles")
    try:
        migrate_legacy_gmail_token()
        return list_profiles()
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/profiles/activate")
def profiles_activate(payload: ActivateProfileRequest):
    """Switch the active Gmail or Telegram profile."""
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        return set_active_profile(payload.platform, payload.account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/profiles/gmail/add")
async def profiles_gmail_add():
    """Authenticate a new Gmail account via OAuth and activate its profile."""
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        return await asyncio.to_thread(add_or_reconnect_gmail_profile)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.delete("/api/profiles/{platform}/{account_key:path}")
async def profiles_delete(
    platform: Literal["gmail", "telegram"], account_key: str, request: Request
):
    """Delete a saved profile, logging out Telegram sessions safely before removing local files."""
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        if platform == "telegram":
            _require_local_request(request)
            return await remove_and_logout_telegram_profile(account_key)
        return delete_profile(platform, account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/start")
async def telegram_auth_start(
    payload: TelegramAuthStartRequest, request: Request
):
    """Local-only: start an in-app Telegram sign-in flow and request a login code."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        return await start_telegram_auth(
            payload.phone, reconnect_account_key=payload.reconnect_account_key
        )
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/resend")
async def telegram_auth_resend(
    payload: TelegramAuthFlowRequest, request: Request
):
    """Local-only: resend the Telegram login code for an active flow."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    try:
        return await resend_telegram_auth_code(payload.flow_id)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/verify-code")
async def telegram_auth_verify_code(
    payload: TelegramAuthCodeRequest, request: Request
):
    """Local-only: verify login code; returns PASSWORD_REQUIRED if 2FA is enabled."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        return await verify_telegram_auth_code(payload.flow_id, payload.code)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/verify-password")
async def telegram_auth_verify_password(
    payload: TelegramAuthPasswordRequest, request: Request
):
    """Local-only: verify Telegram two-step verification password for an active flow."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        return await verify_telegram_auth_password(payload.flow_id, payload.password)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/cancel")
async def telegram_auth_cancel(
    payload: TelegramAuthFlowRequest, request: Request
):
    """Local-only: cancel an unfinished Telegram sign-in flow and delete temp files."""
    _require_local_request(request)
    try:
        return await cancel_telegram_auth(payload.flow_id)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/qr/start")
async def telegram_auth_qr_start(
    request: Request,
    payload: TelegramQrStartRequest | None = None,
):
    """Local-only: start a QR login flow and return an SVG QR code."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    require_schema("luna_profiles", "luna_settings", "audit_logs")
    try:
        reconnect_key = payload.reconnect_account_key if payload else None
        return await start_telegram_qr_auth(reconnect_account_key=reconnect_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.get("/api/telegram/auth/qr/status/{flow_id}")
async def telegram_auth_qr_status(flow_id: str, request: Request):
    """Local-only: poll active QR login status (QR_PENDING, EXPIRED, PASSWORD_REQUIRED, CONNECTED)."""
    _require_local_request(request)
    try:
        return await get_telegram_qr_status(flow_id)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/auth/qr/refresh")
async def telegram_auth_qr_refresh(
    payload: TelegramAuthFlowRequest, request: Request
):
    """Local-only: refresh an expired QR login token and SVG."""
    client_host = _require_local_request(request)
    check_auth_rate_limit(client_host)
    try:
        return await refresh_telegram_qr_auth(payload.flow_id)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/triage/gmail")
def trigger_gmail_triage(limit: int = 10, account_key: str | None = None):
    """Classify unread Gmail messages for the requested or active profile."""
    require_schema("luna_profiles", "messages.classification_status", "audit_logs")
    try:
        return triage_unread_emails(max_results=limit, account_key=account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/scan/gmail/historical")
def trigger_historical_scan(
    batch_size: int = 25,
    account_key: str | None = None,
    folder: Literal["ALL", "INBOX", "SENT", "SPAM", "TRASH"] = "ALL",
):
    """Run or resume a paginated historical metadata sync over Gmail (All, Inbox, Sent, Spam, Trash)."""
    require_schema(
        "luna_profiles",
        "scan_jobs.account_key",
        "messages.classification_status",
        "audit_logs",
    )
    try:
        return run_historical_scan(
            batch_size=batch_size, account_key=account_key, folder=folder
        )
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/classify/gmail")
def trigger_gmail_classification(
    batch_size: int = 15, account_key: str | None = None
):
    """Classify metadata-synced pending Gmail messages in quota-aware batches."""
    require_schema("luna_profiles", "messages.classification_status", "audit_logs")
    try:
        return classify_pending_gmail(batch_size=batch_size, account_key=account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.get("/api/scan/status")
def scan_status(account_key: str | None = None, folder: str | None = None):
    """Return the latest Gmail scan_jobs progress record for a specific or active profile."""
    require_schema("luna_profiles", "scan_jobs.account_key")
    try:
        if account_key is not None:
            profile = resolve_profile("gmail", account_key)
            latest = get_latest_scan_status(
                account_key=profile["account_key"], folder=folder
            )
        else:
            latest = get_latest_scan_status(folder=folder)
        if latest is None:
            return {"status": "IDLE", "message": "No scan jobs found."}
        return latest
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/cleanup/decision")
def cleanup_decision(payload: CleanupDecisionRequest):
    """Approve, reject, or permanently keep a deletion-eligible message."""
    require_schema("messages.classification_status", "audit_logs")
    try:
        return handle_cleanup_decision(payload.message_id, payload.action)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/cleanup/restore")
def cleanup_restore(payload: CleanupRestoreRequest):
    """Restore a trashed message from Gmail Trash and mark it kept."""
    require_schema("messages.classification_status", "audit_logs")
    try:
        return handle_cleanup_restore(payload.message_id)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.get("/api/stats")
def stats(
    account_key: list[str] | None = Query(default=None),
    platform: Literal["gmail", "telegram"] | None = Query(default=None),
):
    """Return category counts, cleanup metrics, and scan failures scoped to platform & account_key."""
    if platform == "telegram":
        require_schema("messages.classification_status")
    else:
        require_schema("messages.classification_status", "scan_jobs.account_key")
    try:
        return get_system_stats(account_keys=account_key, platform=platform)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.get("/api/telegram/entities")
async def telegram_entities(
    limit: int | None = None,
    account_key: str | None = None,
    refresh: bool = False,
):
    """List all Telegram dialogs (uncapped, including archived) for the requested or active profile."""
    require_schema("luna_profiles", "telegram_dialogs")
    try:
        return await list_telegram_entities(
            limit=limit, account_key=account_key, refresh=refresh
        )
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/sync")
async def telegram_sync(account_key: str | None = None):
    """Sync all Telegram dialogs (including archived) into telegram_dialogs."""
    require_schema("luna_profiles", "telegram_dialogs")
    try:
        return await sync_telegram_dialogs(account_key=account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/dialogs/{dialog_id}/suggestion")
async def telegram_dialog_suggestion(
    dialog_id: int, payload: TelegramSuggestionRequest
):
    """Persist user suggestion override for a Telegram dialog so resyncs preserve it."""
    require_schema("luna_profiles", "telegram_dialogs", "audit_logs")
    try:
        return await asyncio.to_thread(
            update_telegram_dialog_suggestion,
            dialog_id,
            payload.suggestion,
            payload.account_key,
            payload.reason,
        )
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/telegram/bulk-leave")
async def telegram_bulk_leave(
    payload: BulkLeaveRequest, account_key: str | None = None
):
    """Leave/delete multiple Telegram dialogs with rate-limit pacing."""
    require_schema("luna_profiles", "telegram_dialogs", "audit_logs")
    try:
        target_key = (
            payload.account_key if payload.account_key is not None else account_key
        )
        return await bulk_leave_telegram_dialogs(
            payload.dialog_ids, account_key=target_key
        )
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/triage/telegram")
async def trigger_telegram_triage(limit: int = 15, account_key: str | None = None):
    """Fetch unread Telegram dialogs for the requested or active profile and stage approvals."""
    require_schema(
        "luna_profiles",
        "telegram_dialogs",
        "messages.classification_status",
        "approval_queue",
        "audit_logs",
    )
    try:
        return await triage_telegram_dialogs(limit=limit, account_key=account_key)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/approvals/decide")
async def decide_approval(payload: ApprovalDecisionRequest):
    """Approve or reject a staged item in approval_queue."""
    require_schema("approval_queue", "audit_logs")
    try:
        return await execute_approval_decision(payload.approval_id, payload.action)
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/settings/cleanup")
def update_cleanup_settings(payload: CleanupSettingsRequest):
    """Update auto-cleanup settings (row id=1) and record audit trail."""
    require_schema("luna_settings", "audit_logs")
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
        _raise_endpoint_error(exc)


@app.get("/api/scheduler/status")
def scheduler_status():
    """Return registered APScheduler jobs and Telegram polling status."""
    return get_scheduler_status()


@app.post("/api/scheduler/run-cleanup-now")
async def run_cleanup_now():
    """Manually trigger the 30/60/85/90-day commercial cleanup sweep."""
    require_schema("luna_settings", "messages.classification_status", "audit_logs")
    try:
        return await run_commercial_cleanup_cycle()
    except Exception as exc:
        _raise_endpoint_error(exc)


@app.post("/api/chat/ask")
async def ask_luna_chat(payload: ChatAskRequest):
    """Answer natural-language questions scoped to active Gmail/Telegram accounts."""
    require_schema("messages.classification_status")
    try:
        preferred = None if payload.provider == "auto" else payload.provider
        return await asyncio.to_thread(
            answer_user_question,
            payload.question,
            payload.platform,
            preferred,
            payload.account_key,
            payload.account_keys,
        )
    except Exception as exc:
        _raise_endpoint_error(exc)
