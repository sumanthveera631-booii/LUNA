import asyncio
from datetime import datetime, timezone
import logging

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from app.config import TELEGRAM_API_HASH, TELEGRAM_API_ID
from app.connectors.gmail_client import (
    trash_gmail_message,
    triage_unread_emails,
)
from app.connectors.telegram_client import (
    cleanup_expired_auth_flows,
    has_any_telegram_session,
    triage_telegram_dialogs,
)
from app.db.schema_guard import get_schema_state
from app.db.supabase_client import supabase

logger = logging.getLogger(__name__)

scheduler = AsyncIOScheduler()
_paused_due_to_schema: set[str] = set()


def has_telegram_session() -> bool:
    """Return True if an active or legacy Telegram session exists."""
    try:
        return has_any_telegram_session()
    except Exception:
        return False


def is_telegram_ready() -> bool:
    """Return True when Telegram session file and API credentials are present."""
    return bool(
        has_telegram_session() and TELEGRAM_API_ID and TELEGRAM_API_HASH
    )


def _parse_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _log_scheduler_audit(
    action_type: str,
    target_summary: str,
    reasoning: str,
    platform: str = "system",
    message_id: str | None = None,
    details: dict | None = None,
) -> None:
    if supabase is None:
        return
    payload = {
        "platform": platform,
        "action_type": action_type,
        "action": action_type,
        "target_summary": target_summary[:255],
        "reasoning": reasoning,
        "was_overridden": False,
        "details": details or {},
    }
    if message_id is not None:
        payload["message_id"] = message_id
    supabase.table("audit_logs").insert(payload).execute()


async def poll_new_emails() -> None:
    """Poll unread Gmail inbox messages every 10 minutes."""
    try:
        result = await asyncio.to_thread(triage_unread_emails, 10)
        logger.info("SCHEDULER_GMAIL_POLL: %s", result)
        print(f"SCHEDULER_GMAIL_POLL: {result}")
    except Exception as exc:
        logger.exception("SCHEDULER_GMAIL_POLL error: %s", exc)
        print(f"SCHEDULER_GMAIL_POLL error: {exc}")


async def poll_telegram_safe() -> None:
    """Poll unread Telegram dialogs if session & credentials exist; else skip."""
    if not is_telegram_ready():
        logger.info("Telegram session not authorized yet — skipping")
        print("Telegram session not authorized yet — skipping")
        return

    try:
        result = await triage_telegram_dialogs(limit=15)
        logger.info("SCHEDULER_TELEGRAM_POLL: %s", result)
        print(f"SCHEDULER_TELEGRAM_POLL: {result}")
    except Exception as exc:
        logger.exception("SCHEDULER_TELEGRAM_POLL error: %s", exc)
        print(f"SCHEDULER_TELEGRAM_POLL error: {exc}")


def _check_reminders_sync() -> dict:
    if supabase is None:
        return {"sent": 0, "skipped": "supabase_not_configured"}

    now_iso = datetime.now(timezone.utc).isoformat()
    due_res = (
        supabase.table("reminders")
        .select("*")
        .eq("status", "ACTIVE")
        .lte("remind_at", now_iso)
        .execute()
    )
    due_rows = due_res.data or []
    sent_count = 0

    for reminder in due_rows:
        reminder_id = reminder["id"]
        message_id = reminder.get("message_id")
        next_count = (reminder.get("reminder_count") or 0) + 1

        supabase.table("reminders").update(
            {"status": "SENT", "reminder_count": next_count}
        ).eq("id", reminder_id).execute()

        _log_scheduler_audit(
            action_type="SENT_REMINDER",
            target_summary=f"Due reminder #{next_count}",
            reasoning="Reminder reached scheduled remind_at timestamp.",
            platform="system",
            message_id=message_id,
            details={
                "reminder_id": reminder_id,
                "remind_at": reminder.get("remind_at"),
                "reminder_count": next_count,
            },
        )
        sent_count += 1

    return {"sent": sent_count}


async def check_reminders() -> dict:
    """Process due reminders every 30 minutes."""
    try:
        result = await asyncio.to_thread(_check_reminders_sync)
        logger.info("SCHEDULER_REMINDERS: %s", result)
        return result
    except Exception as exc:
        logger.exception("SCHEDULER_REMINDERS error: %s", exc)
        print(f"SCHEDULER_REMINDERS error: {exc}")
        return {"error": str(exc)}


def _run_commercial_cleanup_sync() -> dict:
    if supabase is None:
        return {"status": "skipped", "reason": "supabase_not_configured"}

    settings_res = (
        supabase.table("luna_settings")
        .select("*")
        .eq("id", 1)
        .limit(1)
        .execute()
    )
    if not settings_res.data:
        return {"status": "skipped", "reason": "settings_missing"}

    settings = settings_res.data[0]
    if not settings.get("auto_cleanup_enabled", False):
        return {"status": "skipped", "reason": "auto_cleanup_disabled"}

    retention_days = int(settings.get("commercial_retention_days") or 90)
    now = datetime.now(timezone.utc)

    candidates = (
        supabase.table("messages")
        .select("*")
        .eq("category", "COMMERCIAL")
        .eq("keep_permanent", False)
        .eq("classification_status", "CLASSIFIED")
        .not_.eq("folder", "SENT")
        .in_("deletion_status", ["APPROVED", "PENDING_REVIEW"])
        .execute()
        .data
        or []
    )

    summary = {
        "status": "completed",
        "checked": len(candidates),
        "trashed": 0,
        "warned_85": 0,
        "reminded_60": 0,
        "reminded_30": 0,
    }

    for msg in candidates:
        if msg.get("folder") == "SENT" or msg.get("classification_status") != "CLASSIFIED":
            continue

        created_dt = _parse_timestamp(msg.get("created_at")) or _parse_timestamp(
            msg.get("received_at")
        )
        if created_dt is None:
            continue

        days_elapsed = (now - created_dt).days
        stage = int(msg.get("reminder_stage") or 0)
        message_id = msg["id"]
        platform = msg.get("platform", "gmail")
        status = msg.get("deletion_status", "PENDING_REVIEW")
        title = msg.get("ai_summary") or msg.get("title") or "Commercial item"

        # Safety rule: only user-approved commercial mail may ever be trashed.
        if status == "APPROVED" and days_elapsed >= retention_days:
            if platform == "gmail" and msg.get("external_id"):
                trash_gmail_message(
                    msg["external_id"], account_key=msg.get("account_key")
                )

            supabase.table("messages").update(
                {"deletion_status": "TRASHED", "reminder_stage": 90}
            ).eq("id", message_id).execute()

            _log_scheduler_audit(
                action_type="AUTO_TRASHED_90D",
                target_summary=title,
                reasoning=f"Approved commercial message reached {days_elapsed} days (>= {retention_days}); moved to Trash.",
                platform=platform,
                message_id=message_id,
                details={"days_elapsed": days_elapsed},
            )
            summary["trashed"] += 1

        elif status == "PENDING_REVIEW" and days_elapsed >= 85 and stage < 85:
            supabase.table("messages").update({"reminder_stage": 85}).eq(
                "id", message_id
            ).execute()
            _log_scheduler_audit(
                action_type="CLEANUP_FINAL_WARNING_DAY_85",
                target_summary=title,
                reasoning="Commercial message reached Day 85 final warning before Trash.",
                platform=platform,
                message_id=message_id,
                details={"days_elapsed": days_elapsed},
            )
            summary["warned_85"] += 1

        elif status == "PENDING_REVIEW" and days_elapsed >= 60 and stage < 60:
            supabase.table("messages").update({"reminder_stage": 60}).eq(
                "id", message_id
            ).execute()
            _log_scheduler_audit(
                action_type="CLEANUP_REMINDER_DAY_60",
                target_summary=title,
                reasoning="Commercial message reached Day 60 cleanup reminder.",
                platform=platform,
                message_id=message_id,
                details={"days_elapsed": days_elapsed},
            )
            summary["reminded_60"] += 1

        elif status == "PENDING_REVIEW" and days_elapsed >= 30 and stage < 30:
            supabase.table("messages").update({"reminder_stage": 30}).eq(
                "id", message_id
            ).execute()
            _log_scheduler_audit(
                action_type="CLEANUP_REMINDER_DAY_30",
                target_summary=title,
                reasoning="Commercial message reached Day 30 cleanup reminder.",
                platform=platform,
                message_id=message_id,
                details={"days_elapsed": days_elapsed},
            )
            summary["reminded_30"] += 1

    return summary


async def run_commercial_cleanup_cycle() -> dict:
    """Run the 30/60/85/90-day commercial cleanup lifecycle sweep."""
    try:
        result = await asyncio.to_thread(_run_commercial_cleanup_sync)
        logger.info("SCHEDULER_COMMERCIAL_CLEANUP: %s", result)
        return result
    except Exception as exc:
        logger.exception("SCHEDULER_COMMERCIAL_CLEANUP error: %s", exc)
        print(f"SCHEDULER_COMMERCIAL_CLEANUP error: {exc}")
        return {"status": "error", "error": str(exc)}


def sync_scheduler_schema_pause(paused_jobs: set[str] | list[str] | None = None) -> None:
    """Pause jobs affected by missing schema and resume recovered jobs."""
    global _paused_due_to_schema
    target_paused = set(paused_jobs or [])

    for job in scheduler.get_jobs():
        if job.id in target_paused:
            scheduler.pause_job(job.id)
        elif job.id in _paused_due_to_schema:
            scheduler.resume_job(job.id)

    _paused_due_to_schema = target_paused


def start_scheduler(paused_jobs: set[str] | list[str] | None = None) -> None:
    """Register all 4 LUNA background jobs, pausing any blocked by missing schema."""
    scheduler.add_job(
        poll_new_emails,
        trigger="interval",
        minutes=10,
        id="poll_new_emails",
        max_instances=1,
        replace_existing=True,
    )
    scheduler.add_job(
        poll_telegram_safe,
        trigger="interval",
        minutes=15,
        id="poll_telegram_safe",
        max_instances=1,
        replace_existing=True,
    )
    scheduler.add_job(
        check_reminders,
        trigger="interval",
        minutes=30,
        id="check_reminders",
        max_instances=1,
        replace_existing=True,
    )
    scheduler.add_job(
        run_commercial_cleanup_cycle,
        trigger="cron",
        hour=9,
        minute=0,
        id="run_commercial_cleanup_cycle",
        max_instances=1,
        replace_existing=True,
    )

    scheduler.add_job(
        cleanup_expired_auth_flows,
        trigger="interval",
        minutes=1,
        id="cleanup_expired_telegram_auth_flows",
        max_instances=1,
        replace_existing=True,
    )

    if not scheduler.running:
        scheduler.start()
        logger.info("LUNA AsyncIOScheduler started with 4 background jobs.")

    sync_scheduler_schema_pause(paused_jobs)


def stop_scheduler() -> None:
    """Gracefully shut down the AsyncIOScheduler."""
    if scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("LUNA AsyncIOScheduler stopped.")


def get_scheduler_status() -> dict:
    """Return running state, schema readiness, registered jobs, and Telegram readiness."""
    schema_state = get_schema_state()
    return {
        "running": scheduler.running,
        "schema_ready": schema_state.get("ready", True),
        "missing_schema": schema_state.get("missing", []),
        "paused_jobs": sorted(_paused_due_to_schema),
        "telegram_session_authorized": has_telegram_session(),
        "telegram_polling": (
            "paused_missing_schema"
            if "poll_telegram_safe" in _paused_due_to_schema
            else ("active" if is_telegram_ready() else "waiting_for_session_auth")
        ),
        "jobs": [
            {
                "id": job.id,
                "paused": job.id in _paused_due_to_schema or job.next_run_time is None,
                "next_run_time": (
                    job.next_run_time.isoformat()
                    if job.next_run_time
                    else None
                ),
            }
            for job in scheduler.get_jobs()
        ],
    }
