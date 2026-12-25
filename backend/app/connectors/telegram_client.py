import asyncio
import base64
from datetime import datetime, timedelta, timezone
import io
import logging
from pathlib import Path
import re
import secrets
import shutil
import time

from telethon import TelegramClient, errors as tg_errors
from telethon.tl import functions, types as tl_types

from app.agent.classifier import classify_message
from app.config import TELEGRAM_API_HASH, TELEGRAM_API_ID
from app.connectors.profile_manager import (
    BACKEND_DIR,
    TELEGRAM_PROFILES_DIR,
    delete_profile,
    get_active_profile,
    get_telegram_session_path,
    register_profile,
    resolve_profile,
)
from app.db.supabase_client import get_existing_external_ids, supabase

logger = logging.getLogger(__name__)

LEGACY_SESSION_FILE = BACKEND_DIR / "luna_telegram.session"

PRIORITY_TO_URGENCY = {"HIGH": 5, "MEDIUM": 3, "LOW": 1}

AUTH_FLOW_TTL_SECONDS = 300
AUTH_RESEND_COOLDOWN_SECONDS = 30
AUTH_MAX_ATTEMPTS = 5
AUTH_IP_WINDOW_SECONDS = 60
AUTH_IP_MAX_REQUESTS = 20


class TelegramAuthError(Exception):
    """Structured user-safe Telegram sign-in error."""

    def __init__(
        self,
        message: str,
        status_code: int = 400,
        error_code: str = "telegram_auth_error",
        retry_after: int | None = None,
    ):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.error_code = error_code
        self.retry_after = retry_after


class TelegramSessionExpiredError(RuntimeError):
    """Raised when a saved Telegram session is missing, expired, or logged out."""


_AUTH_FLOWS: dict[str, dict] = {}
_COMPLETED_QR_RESULTS: dict[str, dict] = {}
_AUTH_IP_HITS: dict[str, list[float]] = {}
_LIVE_CLIENTS: dict[str, TelegramClient] = {}
_LIVE_SYNC_TASKS: dict[str, asyncio.Task] = {}


def _require_supabase():
    if supabase is None:
        raise RuntimeError("Supabase client is not configured.")
    return supabase


def _parse_api_credentials() -> tuple[int, str]:
    if not TELEGRAM_API_ID or not TELEGRAM_API_HASH:
        raise TelegramAuthError(
            "Telegram API credentials (TELEGRAM_API_ID and TELEGRAM_API_HASH) "
            "are missing in backend/.env.",
            status_code=503,
            error_code="missing_credentials",
        )
    try:
        return int(TELEGRAM_API_ID), TELEGRAM_API_HASH
    except ValueError as exc:
        raise TelegramAuthError(
            "TELEGRAM_API_ID must be a valid integer in backend/.env.",
            status_code=503,
            error_code="invalid_credentials",
        ) from exc


def _mask_phone(phone: str) -> str:
    """Mask phone number for logs and UI confirmation, keeping only country prefix & last 2 digits."""
    clean = re.sub(r"\s+", "", phone or "")
    if len(clean) <= 4:
        return "***"
    prefix_len = 2 if clean.startswith("+") else 1
    return f"{clean[:prefix_len]}{'*' * (len(clean) - prefix_len - 2)}{clean[-2:]}"


def _normalize_phone(raw_phone: str) -> str:
    """Normalize phone number and require leading country code (+)."""
    stripped = re.sub(r"[\s().-]+", "", raw_phone or "")
    if not re.fullmatch(r"\+[1-9]\d{6,14}", stripped):
        raise TelegramAuthError(
            "Enter a valid phone number with country code (for example, +14155550123).",
            status_code=400,
            error_code="invalid_phone",
        )
    return stripped


def _create_auth_client(session_base: Path, api_id: int, api_hash: str) -> TelegramClient:
    """Factory for Telethon sign-in clients (isolated for clean mocking)."""
    return TelegramClient(str(session_base), api_id, api_hash)


def _unlink_session_files(session_base: Path) -> None:
    session_file = (
        session_base
        if session_base.suffix == ".session"
        else Path(f"{session_base}.session")
    )
    for candidate in (
        session_file,
        Path(f"{session_file}-journal"),
        Path(f"{session_file}-wal"),
        Path(f"{session_file}-shm"),
    ):
        try:
            candidate.unlink(missing_ok=True)
        except PermissionError as exc:
            logger.warning("Could not delete locked file %s: %s", candidate.name, exc)


async def _close_client_session(client) -> None:
    """Disconnect Telethon client and explicitly close SQLite handle (prevents Windows locks)."""
    if client is None:
        return
    try:
        await client.disconnect()
    except Exception:
        pass
    session = getattr(client, "session", None)
    close_fn = getattr(session, "close", None)
    if callable(close_fn):
        try:
            close_fn()
        except Exception:
            pass


def cleanup_stale_pending_sessions() -> int:
    """Remove orphaned _pending_auth_*.session files left behind by reload/crash."""
    if not TELEGRAM_PROFILES_DIR.exists():
        return 0
    removed = 0
    for file_path in TELEGRAM_PROFILES_DIR.glob("_pending_auth_*.session"):
        _unlink_session_files(file_path)
        removed += 1
    return removed


def _describe_next_type(next_type) -> tuple[str | None, str]:
    if next_type is None:
        return None, "Resend will request another code from Telegram."
    cls_name = type(next_type).__name__
    if cls_name == "CodeTypeSms":
        return "sms", "Resend will try sending the code by SMS."
    if cls_name == "CodeTypeCall":
        return "call", "Resend will try an automated verification phone call."
    if cls_name == "CodeTypeMissedCall":
        return "missed_call", "Resend will try a missed verification call."
    if cls_name == "CodeTypeFlashCall":
        return "flash_call", "Resend will try a brief flash call."
    if cls_name == "CodeTypeFragmentSms":
        return "fragment", "Next method uses Fragment SMS (unsupported here; use QR code instead)."
    return cls_name, "Resend will ask Telegram for the next delivery method."


def _describe_sent_code(sent) -> dict:
    """Inspect Telethon SentCode.type and SentCode.next_type into safe user guidance."""
    sent_type = getattr(sent, "type", None)
    next_type = getattr(sent, "next_type", None)
    next_key, resend_message = _describe_next_type(next_type)

    if sent_type is None:
        return {
            "delivery_type": "app",
            "delivery_message": "Code sent to your Telegram app (check your 'Telegram' chat on any signed-in device).",
            "next_type": next_key,
            "resend_message": resend_message,
        }

    cls_name = type(sent_type).__name__
    if cls_name == "SentCodeTypeApp":
        return {
            "delivery_type": "app",
            "delivery_message": "Code sent to your Telegram app (open the 'Telegram' chat on your phone or desktop app).",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name in {"SentCodeTypeSms", "SentCodeTypeSmsWord", "SentCodeTypeSmsPhrase"}:
        hint = getattr(sent_type, "beginning", None)
        extra = f" Look for phrase starting with '{hint}'." if hint else ""
        return {
            "delivery_type": "sms",
            "delivery_message": f"Code sent via SMS to your phone.{extra}",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name == "SentCodeTypeCall":
        return {
            "delivery_type": "call",
            "delivery_message": "Telegram is calling your phone to read the verification code aloud.",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name == "SentCodeTypeMissedCall":
        prefix = getattr(sent_type, "prefix", "") or ""
        return {
            "delivery_type": "missed_call",
            "delivery_message": f"Telegram is placing a missed call (prefix {prefix or '...'}). Enter the trailing digits.",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name == "SentCodeTypeFlashCall":
        return {
            "delivery_type": "flash_call",
            "delivery_message": "Telegram is making a brief flash call to verify your number.",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name == "SentCodeTypeEmailCode":
        pattern = getattr(sent_type, "email_pattern", "") or "your recovery email"
        return {
            "delivery_type": "email",
            "delivery_message": f"Code sent to your Telegram verification email ({pattern}).",
            "next_type": next_key,
            "resend_message": resend_message,
        }
    if cls_name == "SentCodeTypeSetUpEmailRequired":
        raise TelegramAuthError(
            "Telegram requires configuring a login email on this account first. "
            "Set it up in the official Telegram app, or use Sign in with QR code instead.",
            status_code=400,
            error_code="email_setup_required",
        )
    if cls_name == "SentCodeTypeFragmentSms":
        raise TelegramAuthError(
            "This number uses Fragment SMS verification, which isn't supported via phone code here. "
            "Use Sign in with QR code instead.",
            status_code=400,
            error_code="unsupported_delivery",
        )
    if cls_name == "SentCodeTypeFirebaseSms":
        raise TelegramAuthError(
            "Telegram requested mobile Firebase verification for this attempt. "
            "Use Sign in with QR code instead.",
            status_code=400,
            error_code="unsupported_delivery",
        )

    raise TelegramAuthError(
        f"Unsupported Telegram verification method ({cls_name}). Use Sign in with QR code instead.",
        status_code=400,
        error_code="unsupported_delivery",
    )


def _render_qr_svg_data_uri(qr_url: str) -> str:
    """Render high-contrast scannable QR SVG data URI using segno."""
    try:
        import segno
    except ImportError as exc:
        raise TelegramAuthError(
            "QR rendering requires 'segno'. Install it with: pip install segno==1.6.1",
            status_code=503,
            error_code="missing_qr_package",
        ) from exc

    buf = io.BytesIO()
    qr = segno.make(qr_url, error="m")
    qr.save(buf, kind="svg", scale=6, border=2, dark="#000000", light="#FFFFFF")
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"


def _map_telethon_error(exc: Exception) -> TelegramAuthError:
    if isinstance(exc, TelegramAuthError):
        return exc

    flood_types = tuple(
        cls
        for cls in (
            getattr(tg_errors, "FloodWaitError", None),
            getattr(tg_errors, "FloodTestPhoneWaitError", None),
            getattr(tg_errors, "FloodPremiumWaitError", None),
        )
        if cls is not None
    )
    if flood_types and isinstance(exc, flood_types):
        wait_sec = max(1, int(getattr(exc, "seconds", 60)))
        return TelegramAuthError(
            f"Too many attempts. Wait {wait_sec} seconds before trying again.",
            status_code=429,
            error_code="flood_wait",
            retry_after=wait_sec,
        )

    if isinstance(exc, getattr(tg_errors, "PhoneNumberInvalidError", ())):
        return TelegramAuthError(
            "Invalid phone number. Check the country code and digits.",
            status_code=400,
            error_code="invalid_phone",
        )
    if isinstance(
        exc,
        (
            getattr(tg_errors, "PhoneCodeInvalidError", ()),
            getattr(tg_errors, "PhoneCodeEmptyError", ()),
        ),
    ):
        return TelegramAuthError(
            "Incorrect login code. Check the Telegram app and try again.",
            status_code=400,
            error_code="invalid_code",
        )
    if isinstance(
        exc,
        (
            getattr(tg_errors, "PhoneCodeExpiredError", ()),
            getattr(tg_errors, "PhoneHashExpiredError", ()),
        ),
    ):
        return TelegramAuthError(
            "This login code has expired. Click Resend or start over.",
            status_code=400,
            error_code="code_expired",
        )
    if isinstance(
        exc,
        (
            getattr(tg_errors, "PasswordHashInvalidError", ()),
            getattr(tg_errors, "PasswordEmptyError", ()),
        ),
    ):
        return TelegramAuthError(
            "Incorrect two-step verification password.",
            status_code=400,
            error_code="invalid_password",
        )
    if isinstance(exc, getattr(tg_errors, "PhoneNumberBannedError", ())):
        return TelegramAuthError(
            "This phone number is restricted by Telegram.",
            status_code=403,
            error_code="phone_banned",
        )
    if isinstance(exc, getattr(tg_errors, "PhoneNumberUnoccupiedError", ())):
        return TelegramAuthError(
            "No Telegram account exists for this number. LUNA cannot create new Telegram accounts — register in the official Telegram app first.",
            status_code=400,
            error_code="account_not_found",
        )
    return TelegramAuthError(
        "Telegram sign-in failed. Please verify your details and try again.",
        status_code=400,
        error_code="telegram_auth_failed",
    )


def check_auth_rate_limit(client_key: str) -> None:
    """Sliding-window per-client rate limiter for Telegram auth routes."""
    now = time.monotonic()
    hits = [
        ts
        for ts in _AUTH_IP_HITS.get(client_key, [])
        if now - ts < AUTH_IP_WINDOW_SECONDS
    ]
    if len(hits) >= AUTH_IP_MAX_REQUESTS:
        retry_after = max(1, int(AUTH_IP_WINDOW_SECONDS - (now - hits[0])))
        _AUTH_IP_HITS[client_key] = hits
        raise TelegramAuthError(
            f"Too many sign-in requests. Try again in {retry_after} seconds.",
            status_code=429,
            error_code="rate_limited",
            retry_after=retry_after,
        )
    hits.append(now)
    _AUTH_IP_HITS[client_key] = hits


def _resolve_session_file(account_key: str | None = None) -> tuple[dict | None, Path]:
    if account_key is not None:
        profile = resolve_profile("telegram", account_key)
        token_ref = profile.get("token_ref") if profile else None
        if not token_ref:
            raise RuntimeError(
                f"Telegram session path missing for profile '{account_key}'."
            )
        path = Path(token_ref)
        return profile, path if path.is_absolute() else BACKEND_DIR / path

    profile = get_active_profile("telegram")
    if profile is not None:
        token_ref = profile.get("token_ref")
        if not token_ref:
            raise RuntimeError(
                f"Telegram session path missing for active profile '{profile.get('account_key')}'."
            )
        path = Path(token_ref)
        return profile, path if path.is_absolute() else BACKEND_DIR / path

    return None, LEGACY_SESSION_FILE


def has_any_telegram_session() -> bool:
    """Return True if an active Telegram profile session or legacy session exists."""
    _, session_file = _resolve_session_file()
    return session_file.exists()


async def get_telegram_client(
    account_key: str | None = None,
) -> tuple[TelegramClient, str]:
    """Connect to an authorized Telethon session and auto-register legacy sessions."""
    try:
        api_id, api_hash = _parse_api_credentials()
    except TelegramAuthError as exc:
        raise RuntimeError(exc.message) from exc

    profile, session_file = await asyncio.to_thread(_resolve_session_file, account_key)

    if not session_file.exists():
        raise TelegramSessionExpiredError(
            "Telegram session is missing or expired. Reconnect this account in Settings."
        )

    session_arg = str(session_file.with_suffix(""))
    client = TelegramClient(session_arg, api_id, api_hash)
    await client.connect()

    if not await client.is_user_authorized():
        await client.disconnect()
        raise TelegramSessionExpiredError(
            "Telegram session expired or was logged out. Reconnect this account in Settings."
        )

    me = await client.get_me()
    resolved_key = str(me.id)
    if profile is not None and resolved_key != str(profile.get("account_key")):
        await client.disconnect()
        raise RuntimeError(
            f"Telegram session belongs to account {resolved_key}, expected {profile.get('account_key')}."
        )

    display_name = (
        f"{me.first_name or ''} {me.last_name or ''}".strip()
        or me.username
        or resolved_key
    )

    if profile is None and session_file == LEGACY_SESSION_FILE:
        target_session = get_telegram_session_path(resolved_key)
        await client.disconnect()
        shutil.copy2(LEGACY_SESSION_FILE, target_session)
        rel_ref = str(target_session.relative_to(BACKEND_DIR)).replace("\\", "/")
        await asyncio.to_thread(
            register_profile,
            "telegram",
            resolved_key,
            display_name,
            rel_ref,
            True,
        )
        client = TelegramClient(str(target_session.with_suffix("")), api_id, api_hash)
        await client.connect()

    return client, resolved_key


async def _acquire_telegram_client(
    account_key: str | None = None,
) -> tuple[TelegramClient, str, bool]:
    """Reuse an active live sync client if present; otherwise open a short-lived client."""
    target_key = account_key
    if target_key is None:
        active = await asyncio.to_thread(get_active_profile, "telegram")
        if active:
            target_key = active.get("account_key")

    if target_key and target_key in _LIVE_CLIENTS:
        live = _LIVE_CLIENTS[target_key]
        is_conn = getattr(live, "is_connected", None)
        connected = is_conn() if callable(is_conn) else True
        if connected:
            return live, target_key, False

    client, resolved_key = await get_telegram_client(account_key=account_key)
    return client, resolved_key, True


async def stop_live_telegram_client(account_key: str) -> None:
    """Stop any background sync task and disconnect the live client for account_key."""
    task = _LIVE_SYNC_TASKS.pop(account_key, None)
    if task is not None and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass

    client = _LIVE_CLIENTS.pop(account_key, None)
    if client is not None:
        try:
            await client.disconnect()
        except Exception:
            pass


async def stop_all_live_telegram_clients() -> None:
    """Disconnect all live Telegram clients on backend shutdown."""
    for key in list(set(_LIVE_CLIENTS.keys()) | set(_LIVE_SYNC_TASKS.keys())):
        await stop_live_telegram_client(key)


async def _background_sync_account(account_key: str) -> None:
    try:
        await sync_telegram_dialogs(account_key=account_key)
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Background Telegram sync failed for %s", account_key)


async def start_live_telegram_sync(
    account_key: str, trigger_sync: bool = True
) -> dict:
    """Connect and register the live Telegram client and start initial dialog sync."""
    await stop_live_telegram_client(account_key)
    client, resolved_key = await get_telegram_client(account_key=account_key)
    _LIVE_CLIENTS[resolved_key] = client
    if trigger_sync:
        _LIVE_SYNC_TASKS[resolved_key] = asyncio.create_task(
            _background_sync_account(resolved_key)
        )
    return {"account_key": resolved_key, "live_connected": True, "sync_started": trigger_sync}


def _get_retention_days() -> int:
    db = _require_supabase()
    res = (
        db.table("luna_settings")
        .select("commercial_retention_days")
        .eq("id", 1)
        .limit(1)
        .execute()
    )
    if res.data and res.data[0].get("commercial_retention_days"):
        return int(res.data[0]["commercial_retention_days"])
    return 90


def _log_tg_audit(
    action_type: str,
    target_summary: str,
    reasoning: str,
    account_key: str | None = None,
    message_id: str | None = None,
    confidence: float | None = None,
    was_overridden: bool = False,
    details: dict | None = None,
) -> None:
    db = _require_supabase()
    payload = {
        "platform": "telegram",
        "account_key": account_key,
        "action_type": action_type,
        "action": action_type,
        "target_summary": target_summary[:255] if target_summary else "Telegram",
        "reasoning": reasoning or "Processed by LUNA",
        "confidence": confidence,
        "was_overridden": was_overridden,
        "details": details or {},
    }
    if message_id is not None:
        payload["message_id"] = message_id
    db.table("audit_logs").insert(payload).execute()


def _persist_telegram_triage(
    normalized: dict,
    decision: dict,
    account_key: str,
    dialog_id: str,
    is_group: bool,
    retention_days: int,
) -> tuple[bool, bool]:
    db = _require_supabase()
    primary = decision["primary_category"]
    priority = decision.get("suggested_priority", "LOW")
    is_commercial = primary == "COMMERCIAL"
    is_suspicious = primary == "SPAM_SUSPICIOUS"
    now = datetime.now(timezone.utc)
    title = normalized["title"]
    external_id = normalized["external_id"]

    msg_res = (
        db.table("messages")
        .insert(
            {
                "platform": "telegram",
                "source": "telegram",
                "account_key": account_key,
                "external_id": external_id,
                "sender_name": title,
                "sender_handle": dialog_id,
                "title": title,
                "snippet": normalized["snippet"],
                "ai_summary": decision.get("ai_summary", ""),
                "category": primary,
                "subcategory": decision.get("subcategory"),
                "secondary_labels": decision.get("secondary_labels", []),
                "urgency_score": PRIORITY_TO_URGENCY.get(priority, 2),
                "priority": priority,
                "confidence": decision.get("confidence"),
                "reasoning": decision.get("reasoning", ""),
                "action_required": bool(decision.get("action_required", False)),
                "deadline": decision.get("deadline"),
                "suggested_action": decision.get("suggested_action", ""),
                "deletion_eligible": is_commercial,
                "keep_permanent": False,
                "deletion_status": "PENDING_REVIEW" if is_commercial else "NONE",
                "deletion_scheduled_at": (
                    (now + timedelta(days=retention_days)).isoformat()
                    if is_commercial
                    else None
                ),
                "is_read": False,
                "received_at": normalized["received_at"],
                "reminder_stage": 0,
            }
        )
        .execute()
    )
    message_id = msg_res.data[0]["id"]
    queued = False
    is_important = False

    if primary in {
        "IMPORTANT",
        "PERSONAL",
        "TRANSACTIONS",
        "NEWSLETTERS",
        "LOW_PRIORITY",
    }:
        if decision.get("action_required"):
            hours = 4 if priority == "HIGH" else 24
            db.table("reminders").insert(
                {
                    "message_id": message_id,
                    "remind_at": (now + timedelta(hours=hours)).isoformat(),
                    "reminder_count": 0,
                    "status": "ACTIVE",
                }
            ).execute()
        if primary == "IMPORTANT":
            is_important = True
    elif is_commercial:
        proposed_action = "EXIT_GROUP" if is_group else "ARCHIVE_CHAT"
        db.table("approval_queue").insert(
            {
                "platform": "telegram",
                "account_key": account_key,
                "target_id": dialog_id,
                "target_name": title,
                "proposed_action": proposed_action,
                "ai_reasoning": decision.get("reasoning", ""),
                "spam_ratio": decision.get("confidence"),
                "status": "PENDING",
            }
        ).execute()
        queued = True
    elif is_suspicious:
        db.table("approval_queue").insert(
            {
                "platform": "telegram",
                "account_key": account_key,
                "target_id": dialog_id,
                "target_name": title,
                "proposed_action": "REVIEW_SUSPICIOUS",
                "ai_reasoning": decision.get("reasoning", ""),
                "spam_ratio": decision.get("confidence"),
                "status": "PENDING",
            }
        ).execute()
        queued = True

    _log_tg_audit(
        action_type=f"TG_TRIAGED_{primary}",
        target_summary=decision.get("ai_summary") or title,
        reasoning=decision.get("reasoning", ""),
        account_key=account_key,
        message_id=message_id,
        confidence=decision.get("confidence"),
        details={
            "external_id": external_id,
            "dialog_id": dialog_id,
            "primary_category": primary,
            "subcategory": decision.get("subcategory"),
        },
    )
    return queued, is_important


def _get_approval_item(approval_id: str) -> dict | None:
    db = _require_supabase()
    res = (
        db.table("approval_queue")
        .select("*")
        .eq("id", approval_id)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def _finalize_approval_item(
    approval_id: str,
    status: str,
    action_type: str,
    item: dict,
    reasoning: str,
    was_overridden: bool,
) -> dict:
    db = _require_supabase()
    updated = (
        db.table("approval_queue")
        .update({"status": status})
        .eq("id", approval_id)
        .execute()
    )
    _log_tg_audit(
        action_type=action_type,
        target_summary=item.get("target_name", "Telegram dialog"),
        reasoning=reasoning,
        account_key=item.get("account_key"),
        was_overridden=was_overridden,
        details={
            "approval_id": approval_id,
            "target_id": item.get("target_id"),
            "proposed_action": item.get("proposed_action"),
        },
    )
    return updated.data[0] if updated.data else {"id": approval_id, "status": status}


def _get_existing_tg_ids(external_ids: list[str], account_key: str) -> set[str]:
    db = _require_supabase()
    return get_existing_external_ids(db, "telegram", external_ids, account_key)


async def triage_telegram_dialogs(
    limit: int = 15, account_key: str | None = None
) -> dict:
    """Classify unread Telegram dialogs for the requested or active Telegram profile."""
    if not 1 <= limit <= 100:
        raise ValueError("limit must be between 1 and 100.")

    _require_supabase()
    client, resolved_key, owns_client = await _acquire_telegram_client(
        account_key=account_key
    )
    retention_days = await asyncio.to_thread(_get_retention_days)

    counts = {
        "account_key": resolved_key,
        "processed": 0,
        "queued_for_approval": 0,
        "important": 0,
        "skipped": 0,
    }

    try:
        dialogs = await client.get_dialogs(limit=limit)
        unread_items = []
        for dialog in dialogs:
            if not dialog.unread_count:
                continue
            last_msg_id = dialog.message.id if dialog.message else 0
            unread_items.append((dialog, f"tg_{dialog.id}_{last_msg_id}"))

        existing_ids = await asyncio.to_thread(
            _get_existing_tg_ids,
            [ext_id for _, ext_id in unread_items],
            resolved_key,
        )

        for dialog, external_id in unread_items:
            if external_id in existing_ids:
                counts["skipped"] += 1
                continue

            recent_msgs = await client.get_messages(
                dialog.entity, limit=min(dialog.unread_count, 5)
            )
            texts = [
                m.message.strip()
                for m in recent_msgs
                if getattr(m, "message", None) and m.message.strip()
            ]
            combined_text = (
                " | ".join(texts)
                if texts
                else (
                    getattr(dialog.message, "message", None)
                    or "[Media / non-text message]"
                )
            )

            received_at = (
                dialog.date.astimezone(timezone.utc).isoformat()
                if getattr(dialog, "date", None)
                else datetime.now(timezone.utc).isoformat()
            )
            title = dialog.name or f"Dialog {dialog.id}"

            normalized = {
                "platform": "telegram",
                "external_id": external_id,
                "sender_name": title,
                "sender_handle": str(dialog.id),
                "title": title,
                "snippet": combined_text[:1500],
                "headers": {},
                "received_at": received_at,
            }

            decision = await asyncio.to_thread(classify_message, normalized)
            is_group = bool(
                getattr(dialog, "is_group", False)
                or getattr(dialog, "is_channel", False)
            )
            queued, is_important = await asyncio.to_thread(
                _persist_telegram_triage,
                normalized,
                decision,
                resolved_key,
                str(dialog.id),
                is_group,
                retention_days,
            )
            existing_ids.add(external_id)
            if queued:
                counts["queued_for_approval"] += 1
            if is_important:
                counts["important"] += 1
            counts["processed"] += 1
    finally:
        if owns_client:
            await client.disconnect()

    return counts


async def execute_approval_decision(approval_id: str, action: str) -> dict:
    """Execute or reject a staged Telegram approval_queue proposal."""
    item = await asyncio.to_thread(_get_approval_item, approval_id)
    if not item:
        raise LookupError(f"Approval item {approval_id} not found.")

    if action == "REJECT":
        return await asyncio.to_thread(
            _finalize_approval_item,
            approval_id,
            "REJECTED",
            "REJECTED_TG_EXIT",
            item,
            "User rejected staged Telegram action.",
            True,
        )

    if action == "APPROVE":
        if item.get("proposed_action") == "EXIT_GROUP":
            client, _, owns_client = await _acquire_telegram_client(
                account_key=item.get("account_key")
            )
            try:
                await client.delete_dialog(int(item["target_id"]))
            finally:
                if owns_client:
                    await client.disconnect()

        return await asyncio.to_thread(
            _finalize_approval_item,
            approval_id,
            "APPROVED",
            "APPROVED_TG_EXIT",
            item,
            "User explicitly approved Telegram exit/action.",
            False,
        )

    raise ValueError(f"Unsupported approval action: {action}")


TRADING_SPAM_KEYWORDS = (
    "crypto",
    "trading",
    "signals",
    "forex",
    "binance",
    "pump",
    "airdrop",
    "bet",
    "casino",
    "teen patti",
    "colour prediction",
    "free money",
    "invest",
    "profit",
    "jackpot",
    "usdt",
    "nifty",
    "banknifty",
    "options",
    "intraday",
)

MOVIES_MEDIA_KEYWORDS = (
    "movie",
    "movies",
    "cinema",
    "film",
    "webseries",
    "series",
    "hdrip",
    "bluray",
    "4k",
    "1080p",
    "720p",
    "download",
    "dvd",
    "ott",
    "netflix",
    "prime",
    "tamilrockers",
    "movierulz",
    "ibomma",
    "anime",
    "subtitle",
)

SHOPPING_DEALS_KEYWORDS = (
    "deal",
    "deals",
    "loot",
    "offer",
    "offers",
    "discount",
    "coupon",
    "amazon",
    "flipkart",
    "myntra",
    "ajio",
    "meesho",
    "sale",
    "cashback",
    "promo",
    "shopping",
    "price drop",
    "cheap",
)

FACTS_LEARNING_KEYWORDS = (
    "fact",
    "facts",
    "trivia",
    "knowledge",
    "gk",
    "quiz",
    "science",
    "history",
    "daily",
    "learn",
    "study",
    "notes",
    "pdf",
    "book",
    "coding",
    "python",
    "ai",
    "tech",
    "news",
    "upsc",
    "gate",
    "placement",
    "job",
    "internship",
)

AUTO_ADDED_KEYWORDS = (
    "join",
    "invite",
    "share",
    "earn",
    "referral",
    "sub4sub",
)

SMART_CATEGORIES = (
    "BOTS",
    "TRADING_SPAM",
    "MOVIES_MEDIA",
    "SHOPPING_DEALS",
    "FACTS_LEARNING",
    "AUTO_ADDED_UNNECESSARY",
    "PERSONAL_OTHER",
)


def _matches_keywords(text: str, keywords: tuple[str, ...]) -> bool:
    for kw in keywords:
        if len(kw) <= 4 and " " not in kw:
            if re.search(rf"\b{re.escape(kw)}\b", text):
                return True
        elif kw in text:
            return True
    return False


def _map_display_type(entity_type: str) -> str:
    clean = (entity_type or "").lower()
    if clean == "bot":
        return "Bot"
    if clean == "channel":
        return "Channel"
    if clean == "private":
        return "Person"
    return "Group"


def classify_telegram_dialog(
    name: str,
    username: str,
    entity_type: str,
    last_message: str,
    unread_count: int = 0,
) -> dict:
    """Classify Telegram dialog into display_type, topic, suggestion (Keep/Review/Leave), and reason."""
    clean_name = (name or "").strip()
    clean_user = (username or "").strip().lower()
    clean_type = (entity_type or "").strip().lower()
    display_type = _map_display_type(clean_type)
    combined = f"{clean_name} {clean_user} {last_message or ''}".lower()

    # Never suggest Leave for a Person (private chat)
    if display_type == "Person":
        if _matches_keywords(combined, TRADING_SPAM_KEYWORDS) or _matches_keywords(
            combined, AUTO_ADDED_KEYWORDS
        ):
            return {
                "display_type": "Person",
                "topic": "Personal / Unverified",
                "suggestion": "Review",
                "suggestion_reason": "Direct message contains promotional or trading keywords; review manually (never Leave a person).",
                "smart_category": "PERSONAL_OTHER",
                "is_unnecessary": False,
                "recommended_action": "REVIEW",
            }
        return {
            "display_type": "Person",
            "topic": "Personal & Direct",
            "suggestion": "Keep",
            "suggestion_reason": "Direct conversation with a person.",
            "smart_category": "PERSONAL_OTHER",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if display_type == "Bot" or clean_user.endswith("bot"):
        if _matches_keywords(combined, TRADING_SPAM_KEYWORDS):
            return {
                "display_type": "Bot",
                "topic": "Trading & Spam Bots",
                "suggestion": "Leave",
                "suggestion_reason": "Bot matches trading, crypto signal, or casino keywords.",
                "smart_category": "TRADING_SPAM",
                "is_unnecessary": True,
                "recommended_action": "LEAVE",
            }
        if _matches_keywords(combined, SHOPPING_DEALS_KEYWORDS):
            return {
                "display_type": "Bot",
                "topic": "Shopping & Deals",
                "suggestion": "Keep",
                "suggestion_reason": "Shopping/deals utility bot.",
                "smart_category": "SHOPPING_DEALS",
                "is_unnecessary": False,
                "recommended_action": "KEEP",
            }
        if _matches_keywords(combined, FACTS_LEARNING_KEYWORDS):
            return {
                "display_type": "Bot",
                "topic": "Facts & Learning",
                "suggestion": "Keep",
                "suggestion_reason": "Learning, tech, or productivity bot.",
                "smart_category": "FACTS_LEARNING",
                "is_unnecessary": False,
                "recommended_action": "KEEP",
            }
        return {
            "display_type": "Bot",
            "topic": "Bots & Utilities",
            "suggestion": "Review",
            "suggestion_reason": "Bot purpose is unclear; marked Review.",
            "smart_category": "BOTS",
            "is_unnecessary": False,
            "recommended_action": "REVIEW",
        }

    if _matches_keywords(combined, TRADING_SPAM_KEYWORDS):
        return {
            "display_type": display_type,
            "topic": "Trading & Signals",
            "suggestion": "Leave",
            "suggestion_reason": "Matched trading, crypto pump, or betting spam keywords.",
            "smart_category": "TRADING_SPAM",
            "is_unnecessary": True,
            "recommended_action": "LEAVE",
        }

    if _matches_keywords(combined, MOVIES_MEDIA_KEYWORDS):
        return {
            "display_type": display_type,
            "topic": "Movies & Media",
            "suggestion": "Keep",
            "suggestion_reason": "Matched movies, series, or media keywords.",
            "smart_category": "MOVIES_MEDIA",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, SHOPPING_DEALS_KEYWORDS):
        return {
            "display_type": display_type,
            "topic": "Shopping & Deals",
            "suggestion": "Keep",
            "suggestion_reason": "Matched shopping deals or discount keywords.",
            "smart_category": "SHOPPING_DEALS",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, FACTS_LEARNING_KEYWORDS):
        return {
            "display_type": display_type,
            "topic": "Facts & Learning",
            "suggestion": "Keep",
            "suggestion_reason": "Matched learning, tech, or career keywords.",
            "smart_category": "FACTS_LEARNING",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, AUTO_ADDED_KEYWORDS):
        return {
            "display_type": display_type,
            "topic": "Promotions & Invites",
            "suggestion": "Leave",
            "suggestion_reason": "Matched auto-added invite, referral, or earn patterns.",
            "smart_category": "AUTO_ADDED_UNNECESSARY",
            "is_unnecessary": True,
            "recommended_action": "LEAVE",
        }

    if unread_count > 50:
        return {
            "display_type": display_type,
            "topic": "High-Volume Community",
            "suggestion": "Review",
            "suggestion_reason": f"High unread volume ({unread_count}) with unclear relevance; review before leaving.",
            "smart_category": "AUTO_ADDED_UNNECESSARY",
            "is_unnecessary": False,
            "recommended_action": "REVIEW",
        }

    return {
        "display_type": display_type,
        "topic": "General Community",
        "suggestion": "Review",
        "suggestion_reason": "Unclear topic from title and preview; marked Review.",
        "smart_category": "PERSONAL_OTHER",
        "is_unnecessary": False,
        "recommended_action": "REVIEW",
    }


def _extract_dialog_payload(dialog, account_key: str, existing_row: dict | None) -> dict:
    entity = dialog.entity
    if getattr(entity, "bot", False):
        entity_type = "bot"
    elif dialog.is_channel and not getattr(entity, "megagroup", False):
        entity_type = "channel"
    elif dialog.is_group or getattr(entity, "megagroup", False):
        entity_type = "supergroup" if getattr(entity, "megagroup", False) else "group"
    else:
        entity_type = "private"

    name = dialog.name or f"Dialog {dialog.id}"
    username = getattr(entity, "username", None) or None
    last_message = (getattr(dialog.message, "message", None) or "")[:400]
    last_msg_id = getattr(dialog.message, "id", None)
    unread_count = int(dialog.unread_count or 0)
    is_archived = bool(
        getattr(dialog, "archived", False) or getattr(dialog, "folder_id", 0) == 1
    )
    last_msg_at = (
        dialog.date.astimezone(timezone.utc).isoformat()
        if getattr(dialog, "date", None)
        else None
    )

    classified = classify_telegram_dialog(
        name=name,
        username=username or "",
        entity_type=entity_type,
        last_message=last_message,
        unread_count=unread_count,
    )

    # Preserve user's explicit corrections across resyncs
    if existing_row and existing_row.get("user_override"):
        kept_suggestion = (
            existing_row.get("user_suggestion")
            or existing_row.get("suggestion")
            or classified["suggestion"]
        )
        if classified["display_type"] == "Person" and kept_suggestion == "Leave":
            kept_suggestion = "Review"
        suggestion = kept_suggestion
        suggestion_reason = (
            existing_row.get("suggestion_reason") or "User override preserved"
        )
        user_override = True
        user_suggestion = suggestion
    else:
        suggestion = classified["suggestion"]
        suggestion_reason = classified["suggestion_reason"]
        user_override = False
        user_suggestion = None

    now_iso = datetime.now(timezone.utc).isoformat()
    return {
        "account_key": account_key,
        "dialog_id": int(dialog.id),
        "entity_type": entity_type,
        "display_type": classified["display_type"],
        "title": name,
        "username": username,
        "is_archived": is_archived,
        "unread_count": unread_count,
        "last_message_id": int(last_msg_id) if last_msg_id is not None else None,
        "last_message_preview": last_message,
        "last_message_at": last_msg_at,
        "topic": classified["topic"],
        "suggestion": suggestion,
        "suggestion_reason": suggestion_reason,
        "classification_status": "CLASSIFIED",
        "user_override": user_override,
        "user_suggestion": user_suggestion,
        "synced_at": now_iso,
        "updated_at": now_iso,
    }


def _persist_telegram_dialogs(account_key: str, rows: list[dict]) -> None:
    db = _require_supabase()
    for i in range(0, len(rows), 200):
        chunk = rows[i : i + 200]
        db.table("telegram_dialogs").upsert(
            chunk, on_conflict="account_key,dialog_id"
        ).execute()
    db.table("luna_profiles").update(
        {
            "last_sync_at": datetime.now(timezone.utc).isoformat(),
            "sync_status": "SYNCED",
            "sync_error": None,
        }
    ).eq("platform", "telegram").eq("account_key", account_key).execute()


def _load_existing_dialog_overrides(account_key: str) -> dict[int, dict]:
    db = _require_supabase()
    rows = (
        db.table("telegram_dialogs")
        .select("dialog_id, user_override, user_suggestion, suggestion, suggestion_reason")
        .eq("account_key", account_key)
        .execute()
        .data
        or []
    )
    return {int(r["dialog_id"]): r for r in rows if r.get("dialog_id") is not None}


def _format_entity_response(row: dict) -> dict:
    entity_type = row.get("entity_type") or "group"
    display_type = row.get("display_type") or _map_display_type(entity_type)
    suggestion = row.get("suggestion") or "Review"
    if display_type == "Person" and suggestion == "Leave":
        suggestion = "Review"
    classified = classify_telegram_dialog(
        name=row.get("title") or "",
        username=row.get("username") or "",
        entity_type=entity_type,
        last_message=row.get("last_message_preview") or "",
        unread_count=int(row.get("unread_count") or 0),
    )
    return {
        "id": int(row["dialog_id"]),
        "name": row.get("title") or f"Dialog {row['dialog_id']}",
        "username": row.get("username") or "",
        "entity_type": entity_type,
        "display_type": display_type,
        "is_archived": bool(row.get("is_archived", False)),
        "unread_count": int(row.get("unread_count") or 0),
        "last_message": (row.get("last_message_preview") or "")[:200],
        "date": row.get("last_message_at"),
        "topic": row.get("topic") or classified["topic"],
        "suggestion": suggestion,
        "suggestion_reason": row.get("suggestion_reason") or classified["suggestion_reason"],
        "user_override": bool(row.get("user_override", False)),
        "classification_status": row.get("classification_status") or "CLASSIFIED",
        "smart_category": classified["smart_category"],
        "is_unnecessary": suggestion == "Leave",
        "recommended_action": suggestion.upper(),
    }


async def sync_telegram_dialogs(account_key: str | None = None) -> dict:
    """Sync ALL Telegram dialogs (including archived, no cap) into telegram_dialogs."""
    _require_supabase()
    client, resolved_key, owns_client = await _acquire_telegram_client(
        account_key=account_key
    )
    existing_map = await asyncio.to_thread(
        _load_existing_dialog_overrides, resolved_key
    )
    records = []

    try:
        async for dialog in client.iter_dialogs():
            records.append(
                _extract_dialog_payload(
                    dialog, resolved_key, existing_map.get(int(dialog.id))
                )
            )
    finally:
        if owns_client:
            await client.disconnect()

    if records:
        await asyncio.to_thread(_persist_telegram_dialogs, resolved_key, records)

    return {
        "account_key": resolved_key,
        "synced": len(records),
        "archived": sum(1 for r in records if r["is_archived"]),
        "preserved_overrides": sum(1 for r in records if r["user_override"]),
    }


async def list_telegram_entities(
    limit: int | None = None,
    account_key: str | None = None,
    refresh: bool = False,
) -> dict:
    """Return persisted Telegram dialogs for account_key (syncing all dialogs if empty/refresh)."""
    db = _require_supabase()
    profile = await asyncio.to_thread(resolve_profile, "telegram", account_key)
    resolved_key = profile["account_key"] if profile else None

    if refresh or not resolved_key:
        sync_res = await sync_telegram_dialogs(account_key=account_key)
        resolved_key = sync_res["account_key"]
    else:
        count_res = await asyncio.to_thread(
            lambda: db.table("telegram_dialogs")
            .select("id", count="exact", head=True)
            .eq("account_key", resolved_key)
            .execute()
        )
        if not (count_res.count or 0):
            await sync_telegram_dialogs(account_key=resolved_key)

    def _fetch_all():
        q = (
            db.table("telegram_dialogs")
            .select("*")
            .eq("account_key", resolved_key)
            .order("last_message_at", desc=True)
        )
        if limit is not None and limit > 0:
            q = q.limit(limit)
        return q.execute().data or []

    rows = await asyncio.to_thread(_fetch_all)
    entities = [_format_entity_response(r) for r in rows]

    type_counts = {"Group": 0, "Channel": 0, "Bot": 0, "Person": 0}
    suggestion_counts = {"Keep": 0, "Review": 0, "Leave": 0}
    smart_counts = {cat: 0 for cat in SMART_CATEGORIES}
    archived_count = 0

    for ent in entities:
        type_counts[ent["display_type"]] = type_counts.get(ent["display_type"], 0) + 1
        suggestion_counts[ent["suggestion"]] = suggestion_counts.get(ent["suggestion"], 0) + 1
        smart_counts[ent["smart_category"]] = smart_counts.get(ent["smart_category"], 0) + 1
        if ent["is_archived"]:
            archived_count += 1

    return {
        "account_key": resolved_key,
        "entities": entities,
        "type_counts": type_counts,
        "suggestion_counts": suggestion_counts,
        "smart_counts": smart_counts,
        "archived_count": archived_count,
        "total": len(entities),
    }


def update_telegram_dialog_suggestion(
    dialog_id: int,
    suggestion: str,
    account_key: str | None = None,
    reason: str | None = None,
) -> dict:
    """Persist a user Keep/Review/Leave override so it survives resyncs (never Leave for a Person)."""
    if suggestion not in {"Keep", "Review", "Leave"}:
        raise ValueError(f"Unsupported suggestion: {suggestion}")

    db = _require_supabase()
    profile = resolve_profile("telegram", account_key)
    if not profile:
        raise LookupError("No active Telegram profile connected.")
    resolved_key = profile["account_key"]

    res = (
        db.table("telegram_dialogs")
        .select("*")
        .eq("account_key", resolved_key)
        .eq("dialog_id", int(dialog_id))
        .limit(1)
        .execute()
    )
    if not res.data:
        raise LookupError(f"Telegram dialog {dialog_id} not found for {resolved_key}.")

    row = res.data[0]
    if (
        row.get("display_type") == "Person" or row.get("entity_type") == "private"
    ) and suggestion == "Leave":
        raise ValueError("Cannot mark a Person dialog as Leave.")

    updated_reason = (reason or "").strip() or f"User corrected suggestion to {suggestion}."
    updated = (
        db.table("telegram_dialogs")
        .update(
            {
                "suggestion": suggestion,
                "user_suggestion": suggestion,
                "user_override": True,
                "suggestion_reason": updated_reason,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        .eq("id", row["id"])
        .execute()
    )

    _log_tg_audit(
        action_type="TG_SUGGESTION_OVERRIDE",
        target_summary=row.get("title") or str(dialog_id),
        reasoning=updated_reason,
        account_key=resolved_key,
        was_overridden=True,
        details={"dialog_id": int(dialog_id), "suggestion": suggestion},
    )

    saved_row = updated.data[0] if updated.data else {**row, "suggestion": suggestion, "user_override": True}
    return _format_entity_response(saved_row)


async def bulk_leave_telegram_dialogs(
    dialog_ids: list[int], account_key: str | None = None
) -> dict:
    """Leave/delete multiple Telegram dialogs with 0.35s rate-limit pacing (never Leave a Person)."""
    if account_key is not None:
        await asyncio.to_thread(resolve_profile, "telegram", account_key)

    unique_ids = list(dict.fromkeys(int(did) for did in dialog_ids))
    if not unique_ids:
        return {"succeeded": [], "failed": [], "total": 0}

    client, resolved_key, owns_client = await _acquire_telegram_client(
        account_key=account_key
    )
    db = _require_supabase()

    def _load_person_ids() -> set[int]:
        res = (
            db.table("telegram_dialogs")
            .select("dialog_id, entity_type")
            .eq("account_key", resolved_key)
            .in_("dialog_id", unique_ids)
            .execute()
        )
        return {
            int(row["dialog_id"])
            for row in (res.data or [])
            if row.get("entity_type") == "private"
        }

    protected_person_ids = await asyncio.to_thread(_load_person_ids)
    succeeded = []
    failed = []

    try:
        for index, did in enumerate(unique_ids):
            if did in protected_person_ids:
                failed.append(
                    {
                        "dialog_id": did,
                        "error": "Person chats cannot be left automatically.",
                    }
                )
                continue
            try:
                await client.delete_dialog(did)
                succeeded.append(did)
            except Exception as exc:
                failed.append({"dialog_id": did, "error": str(exc)})
            if index < len(unique_ids) - 1:
                await asyncio.sleep(0.35)
    finally:
        if owns_client:
            await client.disconnect()

    if succeeded:
        def _delete_synced():
            db = _require_supabase()
            db.table("telegram_dialogs").delete().eq(
                "account_key", resolved_key
            ).in_("dialog_id", succeeded).execute()

        await asyncio.to_thread(_delete_synced)

    await asyncio.to_thread(
        _log_tg_audit,
        "TG_BULK_LEAVE",
        f"Left {len(succeeded)}/{len(unique_ids)} Telegram dialogs",
        "User executed multi-select bulk leave from Telegram Control.",
        resolved_key,
        None,
        None,
        False,
        {"succeeded": succeeded, "failed": failed, "total": len(unique_ids)},
    )

    return {
        "succeeded": succeeded,
        "failed": failed,
        "total": len(unique_ids),
    }


async def _destroy_auth_flow(flow_id: str) -> None:
    flow = _AUTH_FLOWS.pop(flow_id, None)
    if not flow:
        return

    qr_task = flow.get("qr_task")
    if qr_task is not None and not qr_task.done():
        qr_task.cancel()
        try:
            await qr_task
        except (asyncio.CancelledError, Exception):
            pass

    client = flow.get("client")
    if client is not None and flow.get("phone") and flow.get("phone_code_hash"):
        try:
            await client(
                functions.auth.CancelCodeRequest(
                    phone_number=flow["phone"],
                    phone_code_hash=flow["phone_code_hash"],
                )
            )
        except Exception:
            pass

    await _close_client_session(client)
    temp_base = flow.get("temp_session_base")
    if temp_base is not None:
        _unlink_session_files(temp_base)


async def cleanup_expired_auth_flows() -> int:
    """Disconnect and delete partial session files for any sign-in flows older than 5 minutes."""
    now = time.monotonic()
    expired_ids = [
        fid
        for fid, flow in list(_AUTH_FLOWS.items())
        if now >= flow.get("expires_at", 0)
    ]
    for fid in expired_ids:
        logger.info("Expired unfinished Telegram auth flow %s", fid[:8])
        await _destroy_auth_flow(fid)

    stale_qr = [
        fid
        for fid, item in list(_COMPLETED_QR_RESULTS.items())
        if now >= item.get("_expires_at", 0)
    ]
    for fid in stale_qr:
        _COMPLETED_QR_RESULTS.pop(fid, None)

    return len(expired_ids)


async def _get_active_flow(flow_id: str) -> dict:
    await cleanup_expired_auth_flows()
    flow = _AUTH_FLOWS.get(flow_id)
    if flow is None:
        raise TelegramAuthError(
            "Sign-in session expired, was cancelled, or backend reloaded. Please start again.",
            status_code=410,
            error_code="flow_expired",
        )
    return flow


async def _request_resend_code(client, phone: str, phone_code_hash: str):
    """Advance delivery method via Telethon ResendCodeRequest when callable; fallback to send_code_request for mocks."""
    if callable(client):
        try:
            return await client(
                functions.auth.ResendCodeRequest(
                    phone_number=phone,
                    phone_code_hash=phone_code_hash,
                )
            )
        except TypeError:
            pass
    return await client.send_code_request(phone)


async def start_telegram_auth(
    phone: str, reconnect_account_key: str | None = None
) -> dict:
    """Start an isolated Telegram web sign-in flow and send the login code."""
    await cleanup_expired_auth_flows()
    api_id, api_hash = _parse_api_credentials()
    normalized_phone = _normalize_phone(phone)

    TELEGRAM_PROFILES_DIR.mkdir(parents=True, exist_ok=True)
    flow_id = secrets.token_urlsafe(24)
    temp_base = TELEGRAM_PROFILES_DIR / f"_pending_auth_{flow_id}"
    client = _create_auth_client(temp_base, api_id, api_hash)

    try:
        await client.connect()
        sent = await client.send_code_request(normalized_phone)
        delivery = _describe_sent_code(sent)
    except Exception as exc:
        await _close_client_session(client)
        _unlink_session_files(temp_base)
        raise _map_telethon_error(exc) from exc

    now = time.monotonic()
    _AUTH_FLOWS[flow_id] = {
        "flow_id": flow_id,
        "mode": "phone",
        "client": client,
        "phone": normalized_phone,
        "phone_code_hash": sent.phone_code_hash,
        "temp_session_base": temp_base,
        "reconnect_account_key": reconnect_account_key,
        "step": "code",
        "created_at": now,
        "last_sent_at": now,
        "expires_at": now + AUTH_FLOW_TTL_SECONDS,
        "attempts": 0,
    }
    masked = _mask_phone(normalized_phone)
    logger.info(
        "Started Telegram auth flow %s for %s (delivery=%s, next=%s)",
        flow_id[:8],
        masked,
        delivery["delivery_type"],
        delivery["next_type"],
    )
    return {
        "flow_id": flow_id,
        "status": "CODE_SENT",
        "step": "code",
        "masked_phone": masked,
        **delivery,
        "resend_after": AUTH_RESEND_COOLDOWN_SECONDS,
        "expires_in": AUTH_FLOW_TTL_SECONDS,
    }


async def resend_telegram_auth_code(flow_id: str) -> dict:
    """Resend the Telegram login code using the existing flow client and phone_code_hash."""
    flow = await _get_active_flow(flow_id)
    now = time.monotonic()
    elapsed = now - flow.get("last_sent_at", 0)
    if elapsed < AUTH_RESEND_COOLDOWN_SECONDS:
        wait_sec = max(1, int(AUTH_RESEND_COOLDOWN_SECONDS - elapsed))
        raise TelegramAuthError(
            f"Wait {wait_sec}s before requesting another code.",
            status_code=429,
            error_code="resend_cooldown",
            retry_after=wait_sec,
        )

    client = flow["client"]
    try:
        is_conn = getattr(client, "is_connected", None)
        if not (is_conn() if callable(is_conn) else True):
            await client.connect()
        sent = await _request_resend_code(
            client, flow["phone"], flow["phone_code_hash"]
        )
        delivery = _describe_sent_code(sent)
    except Exception as exc:
        mapped = _map_telethon_error(exc)
        if mapped.error_code in {
            "phone_banned",
            "invalid_phone",
            "email_setup_required",
            "unsupported_delivery",
            "code_expired",
        }:
            await _destroy_auth_flow(flow_id)
        raise mapped from exc

    flow["phone_code_hash"] = sent.phone_code_hash
    flow["last_sent_at"] = now
    flow["expires_at"] = now + AUTH_FLOW_TTL_SECONDS
    logger.info(
        "Resent Telegram auth code for flow %s (delivery=%s)",
        flow_id[:8],
        delivery["delivery_type"],
    )
    return {
        "flow_id": flow_id,
        "status": "CODE_SENT",
        "step": "code",
        "masked_phone": _mask_phone(flow["phone"]),
        **delivery,
        "resend_after": AUTH_RESEND_COOLDOWN_SECONDS,
        "expires_in": AUTH_FLOW_TTL_SECONDS,
    }


async def _finalize_auth_flow(flow_id: str) -> dict:
    flow = _AUTH_FLOWS.get(flow_id)
    if flow is None:
        raise TelegramAuthError(
            "Sign-in session expired.",
            status_code=410,
            error_code="flow_expired",
        )

    client = flow["client"]
    temp_base = flow["temp_session_base"]
    try:
        me = await client.get_me()
        account_key = str(me.id)
        display_name = (
            f"{me.first_name or ''} {me.last_name or ''}".strip()
            or me.username
            or account_key
        )
        await _close_client_session(client)
    except Exception as exc:
        await _destroy_auth_flow(flow_id)
        raise _map_telethon_error(exc) from exc

    _AUTH_FLOWS.pop(flow_id, None)

    # Disconnect any active live client before replacing session on disk so SQLite stays unlocked.
    await stop_live_telegram_client(account_key)
    target_file = get_telegram_session_path(account_key)
    temp_session_file = Path(f"{temp_base}.session")
    for lock_file in (
        Path(f"{target_file}-journal"),
        Path(f"{target_file}-wal"),
        Path(f"{target_file}-shm"),
    ):
        lock_file.unlink(missing_ok=True)
    if temp_session_file.exists():
        shutil.move(str(temp_session_file), str(target_file))
    _unlink_session_files(temp_base)

    rel_ref = str(target_file.relative_to(BACKEND_DIR)).replace("\\", "/")
    saved_profile = await asyncio.to_thread(
        register_profile, "telegram", account_key, display_name, rel_ref, True
    )
    if supabase is not None:
        await asyncio.to_thread(
            _log_tg_audit,
            "CONNECTED_TELEGRAM_PROFILE",
            display_name,
            "Authenticated Telegram account in Settings.",
            account_key,
            None,
            None,
            False,
            {
                "account_key": account_key,
                "mode": flow.get("mode", "phone"),
                "reconnected": bool(flow.get("reconnect_account_key")),
            },
        )

    sync_started = False
    try:
        await start_live_telegram_sync(account_key, trigger_sync=True)
        sync_started = True
    except Exception as exc:
        logger.warning("Signed in %s, deferred live sync start: %s", account_key, exc)

    logger.info("Completed Telegram sign-in for profile %s", account_key)
    return {
        "status": "CONNECTED",
        "step": "success",
        "profile": saved_profile,
        "account_key": account_key,
        "display_name": display_name,
        "sync_started": sync_started,
    }


async def _wait_for_qr_scan(flow_id: str) -> None:
    flow = _AUTH_FLOWS.get(flow_id)
    if not flow:
        return
    qr_login = flow.get("qr_login")
    session_pwd_err = getattr(tg_errors, "SessionPasswordNeededError", None)
    try:
        await qr_login.wait()
        result = await _finalize_auth_flow(flow_id)
        _COMPLETED_QR_RESULTS[flow_id] = {
            **result,
            "_expires_at": time.monotonic() + 60,
        }
    except asyncio.CancelledError:
        raise
    except asyncio.TimeoutError:
        if flow_id in _AUTH_FLOWS:
            _AUTH_FLOWS[flow_id]["qr_status"] = "EXPIRED"
    except Exception as exc:
        if session_pwd_err is not None and isinstance(exc, session_pwd_err):
            if flow_id in _AUTH_FLOWS:
                _AUTH_FLOWS[flow_id]["step"] = "password"
                _AUTH_FLOWS[flow_id]["qr_status"] = "PASSWORD_REQUIRED"
                _AUTH_FLOWS[flow_id]["attempts"] = 0
                _AUTH_FLOWS[flow_id]["expires_at"] = (
                    time.monotonic() + AUTH_FLOW_TTL_SECONDS
                )
            return
        if flow_id in _AUTH_FLOWS:
            mapped = _map_telethon_error(exc)
            _AUTH_FLOWS[flow_id]["qr_status"] = "ERROR"
            _AUTH_FLOWS[flow_id]["qr_error"] = mapped.message
            _AUTH_FLOWS[flow_id]["qr_error_code"] = mapped.error_code


def _qr_seconds_remaining(qr_login) -> int:
    expires = getattr(qr_login, "expires", None)
    if isinstance(expires, datetime):
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        secs = int((expires - datetime.now(timezone.utc)).total_seconds())
        return max(1, secs)
    return 30


async def start_telegram_qr_auth(reconnect_account_key: str | None = None) -> dict:
    """Start an isolated Telethon QR login flow and background wait task."""
    await cleanup_expired_auth_flows()
    api_id, api_hash = _parse_api_credentials()

    TELEGRAM_PROFILES_DIR.mkdir(parents=True, exist_ok=True)
    flow_id = secrets.token_urlsafe(24)
    temp_base = TELEGRAM_PROFILES_DIR / f"_pending_auth_{flow_id}"
    client = _create_auth_client(temp_base, api_id, api_hash)

    try:
        await client.connect()
        qr_login = await client.qr_login()
        qr_svg = _render_qr_svg_data_uri(qr_login.url)
    except Exception as exc:
        await _close_client_session(client)
        _unlink_session_files(temp_base)
        raise _map_telethon_error(exc) from exc

    now = time.monotonic()
    _AUTH_FLOWS[flow_id] = {
        "flow_id": flow_id,
        "mode": "qr",
        "client": client,
        "qr_login": qr_login,
        "qr_status": "QR_PENDING",
        "temp_session_base": temp_base,
        "reconnect_account_key": reconnect_account_key,
        "step": "qr",
        "created_at": now,
        "expires_at": now + AUTH_FLOW_TTL_SECONDS,
        "attempts": 0,
    }
    _AUTH_FLOWS[flow_id]["qr_task"] = asyncio.create_task(_wait_for_qr_scan(flow_id))
    logger.info("Started Telegram QR auth flow %s", flow_id[:8])
    return {
        "flow_id": flow_id,
        "status": "QR_PENDING",
        "step": "qr",
        "qr_svg": qr_svg,
        "expires_in": _qr_seconds_remaining(qr_login),
        "flow_expires_in": AUTH_FLOW_TTL_SECONDS,
    }


async def refresh_telegram_qr_auth(flow_id: str) -> dict:
    """Regenerate an expired QR login token and restart its wait task."""
    flow = await _get_active_flow(flow_id)
    if flow.get("mode") != "qr":
        raise TelegramAuthError(
            "This sign-in flow is not a QR session.",
            status_code=400,
            error_code="invalid_flow_mode",
        )

    old_task = flow.get("qr_task")
    if old_task is not None and not old_task.done():
        old_task.cancel()
        try:
            await old_task
        except (asyncio.CancelledError, Exception):
            pass

    client = flow["client"]
    qr_login = flow["qr_login"]
    try:
        is_conn = getattr(client, "is_connected", None)
        if not (is_conn() if callable(is_conn) else True):
            await client.connect()
        await qr_login.recreate()
        qr_svg = _render_qr_svg_data_uri(qr_login.url)
    except Exception as exc:
        await _destroy_auth_flow(flow_id)
        raise _map_telethon_error(exc) from exc

    flow["qr_status"] = "QR_PENDING"
    flow["step"] = "qr"
    flow["expires_at"] = time.monotonic() + AUTH_FLOW_TTL_SECONDS
    flow["qr_task"] = asyncio.create_task(_wait_for_qr_scan(flow_id))
    return {
        "flow_id": flow_id,
        "status": "QR_PENDING",
        "step": "qr",
        "qr_svg": qr_svg,
        "expires_in": _qr_seconds_remaining(qr_login),
        "flow_expires_in": AUTH_FLOW_TTL_SECONDS,
    }


async def get_telegram_qr_status(flow_id: str) -> dict:
    """Poll status of an active QR login flow (pending, expired, 2FA password, or connected)."""
    completed = _COMPLETED_QR_RESULTS.pop(flow_id, None)
    if completed is not None:
        completed.pop("_expires_at", None)
        return completed

    flow = await _get_active_flow(flow_id)
    qr_status = flow.get("qr_status", "QR_PENDING")
    if qr_status == "ERROR":
        err_msg = flow.get("qr_error") or "QR sign-in failed."
        err_code = flow.get("qr_error_code") or "telegram_auth_failed"
        await _destroy_auth_flow(flow_id)
        raise TelegramAuthError(err_msg, status_code=400, error_code=err_code)

    return {
        "flow_id": flow_id,
        "status": qr_status,
        "step": flow.get("step", "qr"),
        "expires_in": _qr_seconds_remaining(flow.get("qr_login")),
    }


async def verify_telegram_auth_code(flow_id: str, code: str) -> dict:
    """Verify the Telegram login code; transitions to 2FA password step if required."""
    flow = await _get_active_flow(flow_id)
    if flow.get("step") != "code":
        raise TelegramAuthError(
            "This sign-in flow is awaiting your two-step verification password.",
            status_code=400,
            error_code="password_required",
        )

    clean_code = re.sub(r"[\s-]+", "", code or "")
    if not clean_code:
        raise TelegramAuthError(
            "Enter the login code sent to your Telegram app.",
            status_code=400,
            error_code="invalid_code",
        )

    flow["attempts"] = int(flow.get("attempts", 0)) + 1
    if flow["attempts"] > AUTH_MAX_ATTEMPTS:
        await _destroy_auth_flow(flow_id)
        raise TelegramAuthError(
            "Too many incorrect code attempts. Start a new sign-in session.",
            status_code=429,
            error_code="too_many_attempts",
        )

    client = flow["client"]
    session_pwd_err = getattr(tg_errors, "SessionPasswordNeededError", None)
    try:
        is_conn = getattr(client, "is_connected", None)
        if not (is_conn() if callable(is_conn) else True):
            await client.connect()
        await client.sign_in(
            phone=flow["phone"],
            code=clean_code,
            phone_code_hash=flow["phone_code_hash"],
        )
    except Exception as exc:
        if session_pwd_err is not None and isinstance(exc, session_pwd_err):
            flow["step"] = "password"
            flow["attempts"] = 0
            flow["expires_at"] = time.monotonic() + AUTH_FLOW_TTL_SECONDS
            logger.info("Telegram auth flow %s requires 2FA password", flow_id[:8])
            return {
                "flow_id": flow_id,
                "status": "PASSWORD_REQUIRED",
                "step": "password",
                "expires_in": AUTH_FLOW_TTL_SECONDS,
            }
        mapped = _map_telethon_error(exc)
        if mapped.error_code in {"code_expired", "flood_wait", "phone_banned"}:
            await _destroy_auth_flow(flow_id)
        raise mapped from exc

    return await _finalize_auth_flow(flow_id)


async def verify_telegram_auth_password(flow_id: str, password: str) -> dict:
    """Verify the two-step verification password for an active sign-in flow."""
    flow = await _get_active_flow(flow_id)
    if flow.get("step") != "password":
        raise TelegramAuthError(
            "Enter and verify the login code first.",
            status_code=400,
            error_code="code_required",
        )
    if not (password or ""):
        raise TelegramAuthError(
            "Enter your two-step verification password.",
            status_code=400,
            error_code="invalid_password",
        )

    flow["attempts"] = int(flow.get("attempts", 0)) + 1
    if flow["attempts"] > AUTH_MAX_ATTEMPTS:
        await _destroy_auth_flow(flow_id)
        raise TelegramAuthError(
            "Too many incorrect password attempts. Start a new sign-in session.",
            status_code=429,
            error_code="too_many_attempts",
        )

    client = flow["client"]
    try:
        is_conn = getattr(client, "is_connected", None)
        if not (is_conn() if callable(is_conn) else True):
            await client.connect()
        await client.sign_in(password=password)
    except Exception as exc:
        mapped = _map_telethon_error(exc)
        if mapped.error_code in {"flood_wait"}:
            await _destroy_auth_flow(flow_id)
        raise mapped from exc

    return await _finalize_auth_flow(flow_id)


async def cancel_telegram_auth(flow_id: str) -> dict:
    """Cancel an unfinished sign-in flow, disconnect client, and remove temp files."""
    await _destroy_auth_flow(flow_id)
    return {"status": "cancelled"}


async def remove_and_logout_telegram_profile(account_key: str) -> dict:
    """Stop live client, attempt Telegram log_out() cleanly, and remove profile + session file."""
    await stop_live_telegram_client(account_key)
    profile = await asyncio.to_thread(resolve_profile, "telegram", account_key)

    token_ref = profile.get("token_ref") if profile else None
    if token_ref and TELEGRAM_API_ID and TELEGRAM_API_HASH:
        try:
            api_id, api_hash = _parse_api_credentials()
            ref_path = Path(token_ref)
            session_file = ref_path if ref_path.is_absolute() else BACKEND_DIR / ref_path
            if session_file.exists():
                client = _create_auth_client(session_file.with_suffix(""), api_id, api_hash)
                try:
                    await client.connect()
                    if await client.is_user_authorized():
                        await client.log_out()
                finally:
                    await _close_client_session(client)
        except Exception as exc:
            logger.warning("Telegram log_out skipped during removal for %s: %s", account_key, exc)

    return await asyncio.to_thread(delete_profile, "telegram", account_key)


async def _authorize_session() -> None:
    api_id, api_hash = _parse_api_credentials()
    temp_session = BACKEND_DIR / "profiles" / "telegram" / "_pending_login"
    temp_session.parent.mkdir(parents=True, exist_ok=True)
    async with TelegramClient(str(temp_session), api_id, api_hash) as client:
        me = await client.get_me()
        account_key = str(me.id)
        display_name = (
            f"{me.first_name or ''} {me.last_name or ''}".strip()
            or me.username
            or account_key
        )

    target_file = get_telegram_session_path(account_key)
    pending_file = Path(f"{temp_session}.session")
    if pending_file.exists():
        shutil.move(str(pending_file), str(target_file))

    rel_ref = str(target_file.relative_to(BACKEND_DIR)).replace("\\", "/")
    register_profile("telegram", account_key, display_name, rel_ref, activate=True)
    print(
        f"Telegram profile authorized for {display_name} (id={account_key}). "
        f"Saved to {rel_ref}"
    )


if __name__ == "__main__":
    asyncio.run(_authorize_session())
