import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path

from telethon import TelegramClient

from app.agent.classifier import classify_message
from app.config import TELEGRAM_API_HASH, TELEGRAM_API_ID
from app.db.supabase_client import supabase

BACKEND_DIR = Path(__file__).resolve().parents[2]
SESSION_PATH = str(BACKEND_DIR / "luna_telegram")
SESSION_FILE = BACKEND_DIR / "luna_telegram.session"

PRIORITY_TO_URGENCY = {"HIGH": 5, "MEDIUM": 3, "LOW": 1}


def _require_supabase():
    if supabase is None:
        raise RuntimeError("Supabase client is not configured.")
    return supabase


def _parse_api_credentials() -> tuple[int, str]:
    if not TELEGRAM_API_ID or not TELEGRAM_API_HASH:
        raise RuntimeError(
            "TELEGRAM_API_ID and TELEGRAM_API_HASH are required in backend/.env. "
            "Run 'python -m app.connectors.telegram_client' once to log in."
        )
    try:
        return int(TELEGRAM_API_ID), TELEGRAM_API_HASH
    except ValueError as exc:
        raise RuntimeError("TELEGRAM_API_ID must be a valid integer.") from exc


async def get_telegram_client() -> TelegramClient:
    """Connect to an authorized Telethon session without interactive prompts."""
    api_id, api_hash = _parse_api_credentials()
    client = TelegramClient(SESSION_PATH, api_id, api_hash)
    await client.connect()

    if not await client.is_user_authorized():
        await client.disconnect()
        raise RuntimeError(
            "Telegram session is not authorized. "
            "Run 'python -m app.connectors.telegram_client' once for phone/code login."
        )
    return client


def _get_retention_days() -> int:
    db = _require_supabase()
    res = (
        db.table("luna_settings")
        .select("commercial_retention_days")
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
    message_id: str | None = None,
    confidence: float | None = None,
    was_overridden: bool = False,
    details: dict | None = None,
) -> None:
    db = _require_supabase()
    payload = {
        "platform": "telegram",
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


async def triage_telegram_dialogs(limit: int = 15) -> dict:
    """Classify unread Telegram dialogs and stage commercial/suspicious approvals."""
    if not 1 <= limit <= 100:
        raise ValueError("limit must be between 1 and 100.")

    db = _require_supabase()
    client = await get_telegram_client()
    retention_days = _get_retention_days()

    counts = {
        "processed": 0,
        "queued_for_approval": 0,
        "important": 0,
        "skipped": 0,
    }

    try:
        dialogs = await client.get_dialogs(limit=limit)

        for dialog in dialogs:
            if not dialog.unread_count:
                continue

            last_msg_id = dialog.message.id if dialog.message else 0
            external_id = f"tg_{dialog.id}_{last_msg_id}"

            existing = (
                db.table("messages")
                .select("id")
                .eq("external_id", external_id)
                .limit(1)
                .execute()
            )
            if existing.data:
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
            primary = decision["primary_category"]
            priority = decision.get("suggested_priority", "LOW")
            is_commercial = primary == "COMMERCIAL"
            is_suspicious = primary == "SPAM_SUSPICIOUS"
            now = datetime.now(timezone.utc)

            msg_res = (
                db.table("messages")
                .insert(
                    {
                        "platform": "telegram",
                        "source": "telegram",
                        "external_id": external_id,
                        "sender_name": title,
                        "sender_handle": str(dialog.id),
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
                        "action_required": bool(
                            decision.get("action_required", False)
                        ),
                        "deadline": decision.get("deadline"),
                        "suggested_action": decision.get("suggested_action", ""),
                        "deletion_eligible": is_commercial,
                        "keep_permanent": False,
                        "deletion_status": (
                            "PENDING_REVIEW" if is_commercial else "NONE"
                        ),
                        "deletion_scheduled_at": (
                            (now + timedelta(days=retention_days)).isoformat()
                            if is_commercial
                            else None
                        ),
                        "is_read": False,
                        "received_at": received_at,
                        "reminder_stage": 0,
                    }
                )
                .execute()
            )
            message_id = msg_res.data[0]["id"]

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
                            "remind_at": (
                                now + timedelta(hours=hours)
                            ).isoformat(),
                            "reminder_count": 0,
                            "status": "ACTIVE",
                        }
                    ).execute()
                if primary == "IMPORTANT":
                    counts["important"] += 1

            elif is_commercial:
                is_group = bool(
                    getattr(dialog, "is_group", False)
                    or getattr(dialog, "is_channel", False)
                )
                proposed_action = (
                    "EXIT_GROUP" if is_group else "ARCHIVE_CHAT"
                )
                db.table("approval_queue").insert(
                    {
                        "platform": "telegram",
                        "target_id": str(dialog.id),
                        "target_name": title,
                        "proposed_action": proposed_action,
                        "ai_reasoning": decision.get("reasoning", ""),
                        "spam_ratio": decision.get("confidence"),
                        "status": "PENDING",
                    }
                ).execute()
                counts["queued_for_approval"] += 1

            elif is_suspicious:
                db.table("approval_queue").insert(
                    {
                        "platform": "telegram",
                        "target_id": str(dialog.id),
                        "target_name": title,
                        "proposed_action": "REVIEW_SUSPICIOUS",
                        "ai_reasoning": decision.get("reasoning", ""),
                        "spam_ratio": decision.get("confidence"),
                        "status": "PENDING",
                    }
                ).execute()
                counts["queued_for_approval"] += 1

            _log_tg_audit(
                action_type=f"TG_TRIAGED_{primary}",
                target_summary=decision.get("ai_summary") or title,
                reasoning=decision.get("reasoning", ""),
                message_id=message_id,
                confidence=decision.get("confidence"),
                details={
                    "external_id": external_id,
                    "dialog_id": str(dialog.id),
                    "primary_category": primary,
                    "subcategory": decision.get("subcategory"),
                },
            )
            counts["processed"] += 1
    finally:
        await client.disconnect()

    return counts


async def execute_approval_decision(approval_id: str, action: str) -> dict:
    """Execute or reject a staged Telegram approval_queue proposal."""
    db = _require_supabase()
    res = (
        db.table("approval_queue")
        .select("*")
        .eq("id", approval_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise LookupError(f"Approval item {approval_id} not found.")

    item = res.data[0]

    if action == "REJECT":
        updated = (
            db.table("approval_queue")
            .update({"status": "REJECTED"})
            .eq("id", approval_id)
            .execute()
        )
        _log_tg_audit(
            action_type="REJECTED_TG_EXIT",
            target_summary=item.get("target_name", "Telegram dialog"),
            reasoning="User rejected staged Telegram action.",
            was_overridden=True,
            details={
                "approval_id": approval_id,
                "target_id": item.get("target_id"),
                "proposed_action": item.get("proposed_action"),
            },
        )
        return updated.data[0] if updated.data else {"id": approval_id, "status": "REJECTED"}

    if action == "APPROVE":
        if item.get("proposed_action") == "EXIT_GROUP":
            client = await get_telegram_client()
            try:
                await client.delete_dialog(int(item["target_id"]))
            finally:
                await client.disconnect()

        updated = (
            db.table("approval_queue")
            .update({"status": "APPROVED"})
            .eq("id", approval_id)
            .execute()
        )
        _log_tg_audit(
            action_type="APPROVED_TG_EXIT",
            target_summary=item.get("target_name", "Telegram dialog"),
            reasoning="User explicitly approved Telegram exit/action.",
            was_overridden=False,
            details={
                "approval_id": approval_id,
                "target_id": item.get("target_id"),
                "proposed_action": item.get("proposed_action"),
            },
        )
        return updated.data[0] if updated.data else {"id": approval_id, "status": "APPROVED"}

    raise ValueError(f"Unsupported approval action: {action}")


def get_telegram_status() -> dict:
    """Return whether luna_telegram.session exists."""
    cwd_session = Path("luna_telegram.session")
    connected = SESSION_FILE.exists() or cwd_session.exists()
    return {
        "connected": connected,
        "session_file": "luna_telegram.session",
    }


def disconnect_telegram_account() -> dict:
    """Remove luna_telegram.session and clear active_telegram_handle."""
    db = _require_supabase()
    SESSION_FILE.unlink(missing_ok=True)
    Path("luna_telegram.session").unlink(missing_ok=True)

    db.table("luna_settings").upsert(
        {
            "id": 1,
            "active_telegram_handle": None,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
    ).execute()

    _log_tg_audit(
        action_type="DISCONNECTED_TELEGRAM_ACCOUNT",
        target_summary="Telegram session disconnected",
        reasoning="User disconnected Telegram session from Settings.",
        details={"session_file": "luna_telegram.session"},
    )
    return {"status": "disconnected"}


if __name__ == "__main__":
    api_id, api_hash = _parse_api_credentials()
    with TelegramClient(SESSION_PATH, api_id, api_hash) as client:
        me = client.get_me()
        print(
            f"Telegram session authorized for {me.first_name} (id={me.id}). "
            f"Saved to {SESSION_PATH}.session"
        )
