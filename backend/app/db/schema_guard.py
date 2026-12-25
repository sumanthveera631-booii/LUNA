from datetime import datetime, timezone
import logging

from app.db.supabase_client import supabase

logger = logging.getLogger(__name__)

MIGRATION_FILE = "backend/migrations/002_luna_schema_sync.sql"

# Declarative schema probes executed read-only via PostgREST limit(0).
SCHEMA_PROBES = [
    {
        "key": "telegram_dialogs",
        "table": "telegram_dialogs",
        "select": "id, account_key, dialog_id, suggestion, classification_status",
        "affected_jobs": ["poll_telegram_safe"],
    },
    {
        "key": "scan_jobs.account_key",
        "table": "scan_jobs",
        "select": "id, account_key",
        "affected_jobs": [],
    },
    {
        "key": "messages.classification_status",
        "table": "messages",
        "select": "id, classification_status",
        "affected_jobs": [
            "poll_new_emails",
            "poll_telegram_safe",
            "check_reminders",
            "run_commercial_cleanup_cycle",
        ],
    },
    {
        "key": "luna_profiles",
        "table": "luna_profiles",
        "select": "id, platform, account_key, is_active",
        "affected_jobs": ["poll_new_emails", "poll_telegram_safe"],
    },
    {
        "key": "luna_settings",
        "table": "luna_settings",
        "select": "id, auto_cleanup_enabled, commercial_retention_days",
        "affected_jobs": ["run_commercial_cleanup_cycle"],
    },
    {
        "key": "approval_queue",
        "table": "approval_queue",
        "select": "id, platform, account_key, status",
        "affected_jobs": ["poll_telegram_safe"],
    },
    {
        "key": "reminders",
        "table": "reminders",
        "select": "id, message_id, status",
        "affected_jobs": ["check_reminders"],
    },
    {
        "key": "audit_logs",
        "table": "audit_logs",
        "select": "id, platform, account_key",
        "affected_jobs": [],
    },
]

_schema_state = {
    "checked": False,
    "ready": True,
    "missing": [],
    "details": {},
    "affected_jobs": [],
    "checked_at": None,
}
_reported_once = False


class SchemaIncompleteError(RuntimeError):
    """Raised when required database tables or columns are missing."""

    def __init__(self, missing: list[str], message: str | None = None):
        self.missing = missing
        joined = ", ".join(missing) if missing else "unknown schema object"
        super().__init__(
            message
            or (
                f"Database schema is missing required objects: {joined}. "
                f"Run {MIGRATION_FILE} in Supabase SQL Editor and reload."
            )
        )


def is_missing_schema_exception(exc: Exception) -> bool:
    """Detect PostgREST/PostgreSQL missing-table or missing-column errors."""
    msg = str(exc).lower()
    codes = ("42p01", "42703", "pgrst204", "pgrst205")
    if any(code in msg for code in codes):
        return True
    return "does not exist" in msg or "could not find the table" in msg or "schema cache" in msg


def verify_database_schema(db=None, *, force_log: bool = False) -> dict:
    """Verify required tables & columns once, recording missing schema and affected jobs."""
    global _reported_once
    client = db if db is not None else supabase
    checked_at = datetime.now(timezone.utc).isoformat()

    if client is None:
        _schema_state.update(
            {
                "checked": True,
                "ready": False,
                "missing": ["supabase_client"],
                "details": {"supabase_client": "Supabase client is not configured."},
                "affected_jobs": [
                    "poll_new_emails",
                    "poll_telegram_safe",
                    "check_reminders",
                    "run_commercial_cleanup_cycle",
                ],
                "checked_at": checked_at,
            }
        )
        if not _reported_once or force_log:
            _reported_once = True
            logger.error("LUNA schema check skipped: Supabase client is not configured.")
        return dict(_schema_state)

    missing: list[str] = []
    details: dict[str, str] = {}
    affected_jobs: set[str] = set()

    for probe in SCHEMA_PROBES:
        try:
            client.table(probe["table"]).select(probe["select"]).limit(0).execute()
        except Exception as exc:
            if is_missing_schema_exception(exc):
                key = probe["key"]
                missing.append(key)
                details[key] = str(exc)
                affected_jobs.update(probe["affected_jobs"])
            else:
                # Non-schema transient/connection issue: surface in details without hiding
                key = probe["key"]
                missing.append(key)
                details[key] = str(exc)
                affected_jobs.update(probe["affected_jobs"])

    sorted_jobs = sorted(affected_jobs)
    ready = len(missing) == 0
    _schema_state.update(
        {
            "checked": True,
            "ready": ready,
            "missing": missing,
            "details": details,
            "affected_jobs": sorted_jobs,
            "checked_at": checked_at,
        }
    )

    if not ready and (not _reported_once or force_log):
        _reported_once = True
        msg = (
            f"LUNA startup schema check detected missing database objects: {', '.join(missing)}. "
            f"Affected background jobs paused ({', '.join(sorted_jobs) or 'none'}). "
            f"Run {MIGRATION_FILE} in Supabase SQL Editor."
        )
        logger.error(msg)
        print(f"ERROR: {msg}")
    elif ready and force_log:
        logger.info("LUNA schema check passed: all required tables and columns present.")

    return dict(_schema_state)


def get_schema_state() -> dict:
    """Return the cached startup schema status."""
    return dict(_schema_state)


def require_schema(*keys: str) -> None:
    """Raise SchemaIncompleteError (HTTP 503) if any required schema key is missing."""
    if not _schema_state["checked"]:
        return
    missing_needed = [k for k in keys if k in _schema_state["missing"]]
    if missing_needed:
        raise SchemaIncompleteError(missing_needed)


def reset_schema_guard_for_tests() -> None:
    """Reset module cache during unit tests."""
    global _reported_once
    _reported_once = False
    _schema_state.update(
        {
            "checked": False,
            "ready": True,
            "missing": [],
            "details": {},
            "affected_jobs": [],
            "checked_at": None,
        }
    )
