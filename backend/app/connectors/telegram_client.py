import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import shutil

from telethon import TelegramClient

from app.agent.classifier import classify_message
from app.config import TELEGRAM_API_HASH, TELEGRAM_API_ID
from app.connectors.profile_manager import (
    BACKEND_DIR,
    get_active_profile,
    get_telegram_session_path,
    register_profile,
    resolve_profile,
)
from app.db.supabase_client import get_existing_external_ids, supabase

LEGACY_SESSION_FILE = BACKEND_DIR / "luna_telegram.session"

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
    api_id, api_hash = _parse_api_credentials()
    profile, session_file = await asyncio.to_thread(_resolve_session_file, account_key)

    if not session_file.exists():
        raise RuntimeError(
            "Telegram session is not authorized. "
            "Run 'python -m app.connectors.telegram_client' once for phone/code login."
        )

    session_arg = str(session_file.with_suffix(""))
    client = TelegramClient(session_arg, api_id, api_hash)
    await client.connect()

    if not await client.is_user_authorized():
        await client.disconnect()
        raise RuntimeError(
            "Telegram session is not authorized. "
            "Run 'python -m app.connectors.telegram_client' once for phone/code login."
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


def _tg_message_exists(external_id: str, account_key: str) -> bool:
    db = _require_supabase()
    existing = (
        db.table("messages")
        .select("id")
        .eq("platform", "telegram")
        .eq("external_id", external_id)
        .eq("account_key", account_key)
        .limit(1)
        .execute()
    )
    return bool(existing.data)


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
    client, resolved_key = await get_telegram_client(account_key=account_key)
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
            client, _ = await get_telegram_client(
                account_key=item.get("account_key")
            )
            try:
                await client.delete_dialog(int(item["target_id"]))
            finally:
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


def classify_telegram_entity(
    name: str,
    username: str,
    entity_type: str,
    last_message: str,
    unread_count: int = 0,
) -> dict:
    """Fast deterministic smart classifier for Telegram contacts, groups, channels, and bots."""
    clean_name = (name or "").strip()
    clean_user = (username or "").strip().lower()
    clean_type = (entity_type or "").strip().lower()
    combined = f"{clean_name} {clean_user} {last_message or ''}".lower()

    if clean_type == "bot" or clean_user.endswith("bot"):
        return {
            "smart_category": "BOTS",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, TRADING_SPAM_KEYWORDS):
        return {
            "smart_category": "TRADING_SPAM",
            "is_unnecessary": True,
            "recommended_action": "LEAVE",
        }

    if _matches_keywords(combined, MOVIES_MEDIA_KEYWORDS):
        return {
            "smart_category": "MOVIES_MEDIA",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, SHOPPING_DEALS_KEYWORDS):
        return {
            "smart_category": "SHOPPING_DEALS",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    if _matches_keywords(combined, FACTS_LEARNING_KEYWORDS):
        return {
            "smart_category": "FACTS_LEARNING",
            "is_unnecessary": False,
            "recommended_action": "KEEP",
        }

    is_group_or_channel = clean_type in {"group", "supergroup", "channel"}
    if is_group_or_channel and (
        _matches_keywords(combined, AUTO_ADDED_KEYWORDS) or unread_count > 50
    ):
        return {
            "smart_category": "AUTO_ADDED_UNNECESSARY",
            "is_unnecessary": True,
            "recommended_action": "LEAVE",
        }

    return {
        "smart_category": "PERSONAL_OTHER",
        "is_unnecessary": False,
        "recommended_action": "KEEP",
    }


async def list_telegram_entities(
    limit: int = 150, account_key: str | None = None
) -> dict:
    """List Telegram dialogs with smart categories and unnecessary flags."""
    if not 1 <= limit <= 300:
        raise ValueError("limit must be between 1 and 300.")

    client, resolved_key = await get_telegram_client(account_key=account_key)
    smart_counts = {cat: 0 for cat in SMART_CATEGORIES}
    entities = []

    try:
        dialogs = await client.get_dialogs(limit=limit)
        for dialog in dialogs:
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
            username = getattr(entity, "username", None) or ""
            last_message = (
                getattr(dialog.message, "message", None) or ""
            )
            unread_count = int(dialog.unread_count or 0)
            smart = classify_telegram_entity(
                name=name,
                username=username,
                entity_type=entity_type,
                last_message=last_message,
                unread_count=unread_count,
            )
            smart_counts[smart["smart_category"]] += 1

            entities.append(
                {
                    "id": int(dialog.id),
                    "name": name,
                    "username": username,
                    "entity_type": entity_type,
                    "unread_count": unread_count,
                    "last_message": last_message[:200],
                    "date": (
                        dialog.date.astimezone(timezone.utc).isoformat()
                        if getattr(dialog, "date", None)
                        else None
                    ),
                    **smart,
                }
            )
    finally:
        await client.disconnect()

    return {
        "account_key": resolved_key,
        "entities": entities,
        "smart_counts": smart_counts,
        "total": len(entities),
    }


async def bulk_leave_telegram_dialogs(
    dialog_ids: list[int], account_key: str | None = None
) -> dict:
    """Leave/delete multiple Telegram dialogs with 0.35s rate-limit pacing."""
    if account_key is not None:
        await asyncio.to_thread(resolve_profile, "telegram", account_key)

    unique_ids = list(dict.fromkeys(int(did) for did in dialog_ids))
    if not unique_ids:
        return {"succeeded": [], "failed": [], "total": 0}

    client, resolved_key = await get_telegram_client(account_key=account_key)
    succeeded = []
    failed = []

    try:
        for index, did in enumerate(unique_ids):
            try:
                await client.delete_dialog(did)
                succeeded.append(did)
            except Exception as exc:
                failed.append({"dialog_id": did, "error": str(exc)})
            if index < len(unique_ids) - 1:
                await asyncio.sleep(0.35)
    finally:
        await client.disconnect()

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
