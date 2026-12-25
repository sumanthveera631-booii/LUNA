from datetime import datetime, timedelta, timezone
from email.utils import parseaddr, parsedate_to_datetime
import logging
from pathlib import Path
import time

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build

from app.agent.classifier import classify_message
from app.connectors.profile_manager import (
    BACKEND_DIR,
    get_active_profile,
    get_gmail_token_path,
    register_profile,
    resolve_profile,
)
from app.db.schema_guard import SchemaIncompleteError, is_missing_schema_exception
from app.db.supabase_client import get_existing_external_ids, supabase

logger = logging.getLogger(__name__)

SCOPES = ["https://www.googleapis.com/auth/gmail.modify"]

CREDENTIALS_PATH = BACKEND_DIR / "credentials.json"
LEGACY_TOKEN_PATH = BACKEND_DIR / "token.json"

PRIMARY_CATEGORIES = (
    "IMPORTANT",
    "COMMERCIAL",
    "NEWSLETTERS",
    "PERSONAL",
    "TRANSACTIONS",
    "LOW_PRIORITY",
    "SPAM_SUSPICIOUS",
)

GMAIL_CATEGORY_GROUPS = {
    "NEEDS_ATTENTION": ("IMPORTANT", "PERSONAL"),
    "RECORDS": ("TRANSACTIONS",),
    "CAN_CLEAN_UP": ("NEWSLETTERS", "COMMERCIAL", "LOW_PRIORITY", "SPAM_SUSPICIOUS"),
}

PRIORITY_TO_URGENCY = {"HIGH": 5, "MEDIUM": 3, "LOW": 1}

FOLDER_QUERIES = {
    "ALL": (None, True),
    "INBOX": ("in:inbox", False),
    "SENT": ("in:sent", False),
    "SPAM": ("in:spam", True),
    "TRASH": ("in:trash", True),
}


def _require_supabase():
    if supabase is None:
        raise RuntimeError("Supabase client is not configured.")
    return supabase


def _resolve_token_path(token_ref: str) -> Path:
    path = Path(token_ref)
    return path if path.is_absolute() else BACKEND_DIR / path


def migrate_legacy_gmail_token() -> dict | None:
    """Migrate root backend/token.json into backend/profiles/gmail/ and luna_profiles."""
    if not LEGACY_TOKEN_PATH.exists():
        return None
    if get_active_profile("gmail") is not None:
        return None

    credentials = Credentials.from_authorized_user_file(
        str(LEGACY_TOKEN_PATH), SCOPES
    )
    if credentials and credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())

    service = build("gmail", "v1", credentials=credentials)
    email = service.users().getProfile(userId="me").execute().get("emailAddress")
    if not email:
        return None

    target_path = get_gmail_token_path(email)
    target_path.write_text(credentials.to_json(), encoding="utf-8")
    rel_ref = str(target_path.relative_to(BACKEND_DIR)).replace("\\", "/")
    return register_profile("gmail", email, email, rel_ref, activate=True)


def get_gmail_service(account_key: str | None = None):
    """Return (Gmail API service, account_key) for the requested or active profile."""
    if account_key is not None:
        profile = resolve_profile("gmail", account_key)
    else:
        profile = get_active_profile("gmail")
        if profile is None and LEGACY_TOKEN_PATH.exists():
            profile = migrate_legacy_gmail_token()

    if not profile or not profile.get("token_ref"):
        raise RuntimeError(
            "No active Gmail profile connected. Add a Gmail account from the Profile Switcher."
        )

    token_path = _resolve_token_path(profile["token_ref"])
    if not token_path.exists():
        raise RuntimeError(
            f"OAuth token missing for {profile['account_key']}. Reconnect via Profile Switcher."
        )

    credentials = Credentials.from_authorized_user_file(str(token_path), SCOPES)
    if credentials and credentials.expired and credentials.refresh_token:
        credentials.refresh(Request())
        token_path.write_text(credentials.to_json(), encoding="utf-8")

    if not credentials or not credentials.valid:
        raise RuntimeError(
            f"OAuth credentials invalid for {profile['account_key']}. Reconnect via Profile Switcher."
        )

    return build("gmail", "v1", credentials=credentials), profile["account_key"]


def add_or_reconnect_gmail_profile() -> dict:
    """Launch Google OAuth flow, store isolated token file, and activate profile."""
    flow = InstalledAppFlow.from_client_secrets_file(
        str(CREDENTIALS_PATH), SCOPES
    )
    credentials = flow.run_local_server(port=0)
    service = build("gmail", "v1", credentials=credentials)
    email = service.users().getProfile(userId="me").execute().get("emailAddress")
    if not email:
        raise RuntimeError("Unable to retrieve Gmail emailAddress from profile.")

    target_path = get_gmail_token_path(email)
    target_path.write_text(credentials.to_json(), encoding="utf-8")
    rel_ref = str(target_path.relative_to(BACKEND_DIR)).replace("\\", "/")
    profile = register_profile("gmail", email, email, rel_ref, activate=True)

    log_audit(
        action_type="ADDED_GMAIL_PROFILE",
        target_summary=email,
        reasoning="Connected and activated Gmail profile via OAuth.",
        account_key=email,
        details={"email": email},
    )
    return {"status": "connected", "email": email, "profile": profile}


def _fetch_label_map(service) -> dict[str, str]:
    """Return a lowercase-name -> label-id mapping for existing Gmail labels."""
    resp = service.users().labels().list(userId="me").execute()
    return {
        label["name"].lower(): label["id"]
        for label in resp.get("labels", [])
        if label.get("name") and label.get("id")
    }


def ensure_label(
    service, label_name: str, label_cache: dict[str, str] | None = None
) -> str:
    """Find or create a Gmail label (supporting nested 'Parent/Child' names)."""
    clean_name = label_name.strip().strip("/")
    if not clean_name:
        raise ValueError("Label name cannot be empty.")

    cache = label_cache if label_cache is not None else _fetch_label_map(service)
    key = clean_name.lower()
    if key in cache:
        return cache[key]

    if "/" in clean_name:
        parent_name = clean_name.rsplit("/", 1)[0]
        ensure_label(service, parent_name, cache)

    created = (
        service.users()
        .labels()
        .create(
            userId="me",
            body={
                "name": clean_name,
                "labelListVisibility": "labelShow",
                "messageListVisibility": "show",
            },
        )
        .execute()
    )
    cache[key] = created["id"]
    return created["id"]


def _parse_received_at(date_header: str, internal_date_ms: str | None) -> str:
    """Parse email Date header or internalDate into an ISO-8601 UTC string."""
    if date_header:
        try:
            dt = parsedate_to_datetime(date_header)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.astimezone(timezone.utc).isoformat()
        except (TypeError, ValueError):
            pass

    if internal_date_ms:
        try:
            return datetime.fromtimestamp(
                int(internal_date_ms) / 1000, tz=timezone.utc
            ).isoformat()
        except (TypeError, ValueError):
            pass

    return datetime.now(timezone.utc).isoformat()


def _derive_gmail_folder(label_ids: list[str], fallback: str = "INBOX") -> str:
    labels = {str(lbl).upper() for lbl in (label_ids or [])}
    if "TRASH" in labels:
        return "TRASH"
    if "SPAM" in labels:
        return "SPAM"
    if "SENT" in labels and "INBOX" not in labels:
        return "SENT"
    if "INBOX" in labels:
        return "INBOX"
    return fallback if fallback in {"INBOX", "SENT", "SPAM", "TRASH"} else "ARCHIVE"


def extract_email_data(service, gmail_id: str, fallback_folder: str = "INBOX") -> dict:
    """Extract normalized metadata from Gmail while preserving read/inbox state."""
    message = (
        service.users()
        .messages()
        .get(
            userId="me",
            id=gmail_id,
            format="metadata",
            metadataHeaders=["From", "Subject", "Date", "List-Unsubscribe"],
        )
        .execute()
    )

    headers = {
        h["name"].lower(): h["value"]
        for h in message.get("payload", {}).get("headers", [])
    }
    sender_name, sender_email = parseaddr(headers.get("from", ""))
    label_ids = message.get("labelIds", [])

    return {
        "external_id": gmail_id,
        "sender_name": sender_name or sender_email or "Unknown",
        "sender_handle": sender_email,
        "title": headers.get("subject", "(No subject)"),
        "snippet": message.get("snippet", ""),
        "headers": headers,
        "gmail_labels": label_ids,
        "folder": _derive_gmail_folder(label_ids, fallback=fallback_folder),
        "history_id": str(message.get("historyId") or "") or None,
        "is_read": "UNREAD" not in label_ids,
        "received_at": _parse_received_at(
            headers.get("date", ""), message.get("internalDate")
        ),
    }


def _get_retention_days() -> int:
    """Read commercial retention days from luna_settings row id=1, defaulting to 90."""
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


def get_existing_message(external_id: str, account_key: str) -> dict | None:
    """Check whether (external_id, account_key) already exists in Supabase."""
    db = _require_supabase()
    res = (
        db.table("messages")
        .select("id, category")
        .eq("platform", "gmail")
        .eq("external_id", external_id)
        .eq("account_key", account_key)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def _build_metadata_payload(email_data: dict, account_key: str) -> dict:
    """Build an unclassified metadata-first row for messages."""
    return {
        "platform": "gmail",
        "source": "gmail",
        "account_key": account_key,
        "external_id": email_data["external_id"],
        "sender_name": email_data["sender_name"],
        "sender_handle": email_data["sender_handle"],
        "title": email_data["title"],
        "snippet": email_data.get("snippet", ""),
        "ai_summary": "",
        "category": "LOW_PRIORITY",
        "subcategory": None,
        "secondary_labels": [],
        "urgency_score": 1,
        "priority": "LOW",
        "confidence": None,
        "reasoning": "",
        "action_required": False,
        "deadline": None,
        "suggested_action": "",
        "classification_status": "PENDING",
        "folder": email_data.get("folder", "INBOX"),
        "gmail_labels": email_data.get("gmail_labels", []),
        "history_id": email_data.get("history_id"),
        "deletion_eligible": False,
        "keep_permanent": False,
        "deletion_status": "NONE",
        "deletion_scheduled_at": None,
        "is_read": bool(email_data.get("is_read", False)),
        "received_at": email_data["received_at"],
        "reminder_stage": 0,
    }


def save_message(
    email_data: dict, decision: dict, retention_days: int, account_key: str
) -> dict:
    """Insert a classified Gmail message record stamped with account_key."""
    db = _require_supabase()
    now = datetime.now(timezone.utc)
    folder = email_data.get("folder", "INBOX")
    is_cleanup_blocked_folder = folder in {"SENT", "SPAM", "TRASH"}
    deletion_eligible = bool(
        decision.get("deletion_eligible", False) and not is_cleanup_blocked_folder
    )
    priority = decision.get("suggested_priority", "LOW")

    payload = {
        "platform": "gmail",
        "source": "gmail",
        "account_key": account_key,
        "external_id": email_data["external_id"],
        "sender_name": email_data["sender_name"],
        "sender_handle": email_data["sender_handle"],
        "title": email_data["title"],
        "snippet": email_data.get("snippet", ""),
        "ai_summary": decision.get("ai_summary", ""),
        "category": decision["primary_category"],
        "subcategory": decision.get("subcategory"),
        "secondary_labels": decision.get("secondary_labels", []),
        "urgency_score": PRIORITY_TO_URGENCY.get(priority, 2),
        "priority": priority,
        "confidence": decision.get("confidence"),
        "reasoning": decision.get("reasoning", ""),
        "action_required": bool(decision.get("action_required", False)),
        "deadline": decision.get("deadline"),
        "suggested_action": decision.get("suggested_action", ""),
        "classification_status": "CLASSIFIED",
        "folder": folder,
        "gmail_labels": email_data.get("gmail_labels", []),
        "history_id": email_data.get("history_id"),
        "deletion_eligible": deletion_eligible,
        "keep_permanent": False,
        "deletion_status": "PENDING_REVIEW" if deletion_eligible else "NONE",
        "deletion_scheduled_at": (
            (now + timedelta(days=retention_days)).isoformat()
            if deletion_eligible
            else None
        ),
        "is_read": bool(email_data.get("is_read", False)),
        "received_at": email_data["received_at"],
        "reminder_stage": 0,
    }

    res = db.table("messages").insert(payload).execute()
    return res.data[0]


def apply_classification_labels(
    service,
    gmail_id: str,
    decision: dict,
    label_cache: dict[str, str],
) -> list[str]:
    """Apply hierarchical Gmail labels without modifying UNREAD or INBOX."""
    primary = decision["primary_category"]
    subcategory = decision.get("subcategory", "").strip()

    label_names = [f"{primary}/{subcategory}" if subcategory else primary]
    for extra in decision.get("secondary_labels", []):
        if isinstance(extra, str) and extra.strip():
            label_names.append(extra.strip())

    add_ids = []
    for name in dict.fromkeys(label_names):
        add_ids.append(ensure_label(service, name, label_cache))

    if primary == "IMPORTANT" and decision.get("suggested_priority") == "HIGH":
        add_ids.append("STARRED")

    if add_ids:
        service.users().messages().modify(
            userId="me",
            id=gmail_id,
            body={"addLabelIds": list(dict.fromkeys(add_ids))},
        ).execute()

    return label_names


def _compute_remind_at(decision: dict) -> str:
    """Derive reminder timestamp from deadline or priority."""
    deadline = decision.get("deadline")
    if deadline:
        try:
            dt = datetime.fromisoformat(deadline.replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return dt.isoformat()
        except ValueError:
            pass

    hours = 4 if decision.get("suggested_priority") == "HIGH" else 24
    return (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()


def create_reminder_if_needed(message_id: str, decision: dict) -> None:
    """Create a reminder when an email has a deadline or requires action."""
    if not (decision.get("action_required") or decision.get("deadline")):
        return

    db = _require_supabase()
    existing = (
        db.table("reminders")
        .select("id")
        .eq("message_id", message_id)
        .limit(1)
        .execute()
    )
    if existing.data:
        return

    db.table("reminders").insert(
        {
            "message_id": message_id,
            "remind_at": _compute_remind_at(decision),
            "reminder_count": 0,
            "status": "ACTIVE",
        }
    ).execute()


def log_audit(
    action_type: str,
    target_summary: str,
    reasoning: str,
    account_key: str | None = None,
    message_id: str | None = None,
    confidence: float | None = None,
    was_overridden: bool = False,
    details: dict | None = None,
) -> None:
    """Write an audit trail entry to Supabase audit_logs."""
    db = _require_supabase()
    payload = {
        "platform": "gmail",
        "account_key": account_key,
        "action_type": action_type,
        "action": action_type,
        "target_summary": target_summary[:255] if target_summary else "Email",
        "reasoning": reasoning or "Processed by LUNA",
        "confidence": confidence,
        "was_overridden": was_overridden,
        "details": details or {},
    }
    if message_id is not None:
        payload["message_id"] = message_id
    db.table("audit_logs").insert(payload).execute()


def _classify_and_store_message(
    service,
    gmail_id: str,
    account_key: str,
    label_cache: dict[str, str],
    retention_days: int,
    audit_action: str,
    skip_existing_check: bool = False,
) -> tuple[str, bool]:
    """Process one Gmail message; returns (category, skipped)."""
    if not skip_existing_check and get_existing_message(gmail_id, account_key):
        return "", True

    email_data = extract_email_data(service, gmail_id)
    decision = classify_message(email_data)
    applied_labels = apply_classification_labels(
        service, gmail_id, decision, label_cache
    )
    record = save_message(email_data, decision, retention_days, account_key)
    create_reminder_if_needed(record["id"], decision)

    log_audit(
        action_type=audit_action,
        target_summary=decision.get("ai_summary") or email_data["title"],
        reasoning=decision.get("reasoning", ""),
        account_key=account_key,
        message_id=record["id"],
        confidence=decision.get("confidence"),
        details={
            "external_id": gmail_id,
            "primary_category": decision["primary_category"],
            "subcategory": decision["subcategory"],
            "labels": applied_labels,
            "deletion_eligible": decision["deletion_eligible"],
        },
    )
    return decision["primary_category"], False


def triage_unread_emails(
    max_results: int = 10, account_key: str | None = None
) -> dict:
    """Classify unread inbox emails for the requested or active Gmail profile."""
    if not 1 <= max_results <= 100:
        raise ValueError("max_results must be between 1 and 100.")

    db = _require_supabase()
    service, resolved_key = get_gmail_service(account_key=account_key)
    label_cache = _fetch_label_map(service)
    retention_days = _get_retention_days()

    listing = (
        service.users()
        .messages()
        .list(userId="me", q="is:unread in:inbox", maxResults=max_results)
        .execute()
    )

    msg_refs = listing.get("messages", [])
    existing_ids = get_existing_external_ids(
        db,
        "gmail",
        [ref["id"] for ref in msg_refs if ref.get("id")],
        resolved_key,
    )

    counts = {
        "account_key": resolved_key,
        "processed": 0,
        "skipped": 0,
        "failed": 0,
        "categories": {cat: 0 for cat in PRIMARY_CATEGORIES},
        "errors": [],
    }

    for msg_ref in msg_refs:
        gmail_id = msg_ref["id"]
        if gmail_id in existing_ids:
            counts["processed"] += 1
            counts["skipped"] += 1
            continue

        try:
            category, skipped = _classify_and_store_message(
                service,
                gmail_id,
                resolved_key,
                label_cache,
                retention_days,
                "TRIAGED_UNREAD",
                skip_existing_check=True,
            )
            counts["processed"] += 1
            if skipped:
                counts["skipped"] += 1
            else:
                existing_ids.add(gmail_id)
                counts["categories"][category] += 1
        except Exception as exc:
            logger.exception("Failed to triage Gmail message %s", gmail_id)
            counts["failed"] += 1
            counts["errors"].append({"gmail_id": gmail_id, "error": str(exc)})

    return counts


def _get_or_create_scan_job(account_key: str, folder: str = "ALL") -> dict:
    """Resume the latest active/paused Gmail scan job for (account_key, folder) or start a new one."""
    db = _require_supabase()
    clean_folder = folder.upper() if folder in FOLDER_QUERIES else "ALL"
    try:
        latest = (
            db.table("scan_jobs")
            .select("*")
            .eq("platform", "gmail")
            .eq("account_key", account_key)
            .eq("folder", clean_folder)
            .order("started_at", desc=True)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        if is_missing_schema_exception(exc):
            raise SchemaIncompleteError(["scan_jobs.account_key"]) from exc
        raise

    if latest.data:
        job = latest.data[0]
        if (
            job.get("account_key") == account_key
            and job.get("status") in {"RUNNING", "PAUSED"}
        ):
            db.table("scan_jobs").update(
                {"status": "RUNNING", "updated_at": datetime.now(timezone.utc).isoformat()}
            ).eq("id", job["id"]).execute()
            return job

    now = datetime.now(timezone.utc).isoformat()
    try:
        created = (
            db.table("scan_jobs")
            .insert(
                {
                    "platform": "gmail",
                    "account_key": account_key,
                    "folder": clean_folder,
                    "next_page_token": None,
                    "status": "RUNNING",
                    "total_processed": 0,
                    "total_classified": 0,
                    "total_skipped": 0,
                    "total_failed": 0,
                    "total_discovered": 0,
                    "started_at": now,
                    "updated_at": now,
                }
            )
            .execute()
        )
    except Exception as exc:
        if is_missing_schema_exception(exc):
            raise SchemaIncompleteError(["scan_jobs.account_key"]) from exc
        raise
    return created.data[0]


def run_historical_scan(
    batch_size: int = 25,
    account_key: str | None = None,
    folder: str = "ALL",
) -> dict:
    """Resumable per-account metadata sync across ALL Gmail mail (incl. Sent, Spam, Trash)."""
    if not 1 <= batch_size <= 100:
        raise ValueError("batch_size must be between 1 and 100.")

    clean_folder = (folder or "ALL").upper()
    if clean_folder not in FOLDER_QUERIES:
        raise ValueError(f"Unsupported folder: {folder}")

    db = _require_supabase()
    service, resolved_key = get_gmail_service(account_key=account_key)
    job = _get_or_create_scan_job(resolved_key, folder=clean_folder)

    query_str, include_spam_trash = FOLDER_QUERIES[clean_folder]
    list_kwargs = {
        "userId": "me",
        "maxResults": batch_size,
        "includeSpamTrash": include_spam_trash,
    }
    if query_str:
        list_kwargs["q"] = query_str
    if job.get("next_page_token"):
        list_kwargs["pageToken"] = job["next_page_token"]

    try:
        listing = service.users().messages().list(**list_kwargs).execute()
    except Exception as exc:
        db.table("scan_jobs").update(
            {
                "status": "FAILED",
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("id", job["id"]).execute()
        raise exc

    msg_refs = listing.get("messages", [])
    existing_ids = get_existing_external_ids(
        db,
        "gmail",
        [ref["id"] for ref in msg_refs if ref.get("id")],
        resolved_key,
    )

    batch_processed = 0
    batch_saved = 0
    batch_skipped = 0
    batch_failed = 0
    errors = []
    rows_to_insert = []
    latest_history_id = job.get("history_id")

    for msg_ref in msg_refs:
        gmail_id = msg_ref["id"]
        batch_processed += 1
        if gmail_id in existing_ids:
            batch_skipped += 1
            continue

        try:
            fallback_folder = "INBOX" if clean_folder == "ALL" else clean_folder
            email_data = extract_email_data(
                service, gmail_id, fallback_folder=fallback_folder
            )
            if email_data.get("history_id"):
                latest_history_id = email_data["history_id"]
            rows_to_insert.append(_build_metadata_payload(email_data, resolved_key))
            existing_ids.add(gmail_id)
        except Exception as exc:
            logger.exception("Historical metadata sync error on %s", gmail_id)
            batch_failed += 1
            errors.append({"gmail_id": gmail_id, "error": str(exc)})
            log_audit(
                action_type="SCAN_ERROR",
                target_summary=f"Failed metadata sync {gmail_id}",
                reasoning=str(exc),
                account_key=resolved_key,
                details={"external_id": gmail_id, "folder": clean_folder},
            )

    if rows_to_insert:
        db.table("messages").insert(rows_to_insert).execute()
        batch_saved = len(rows_to_insert)

    next_page_token = listing.get("nextPageToken")
    new_status = "PAUSED" if next_page_token else "COMPLETED"
    totals = {
        "total_processed": (job.get("total_processed") or 0) + batch_processed,
        "total_discovered": (job.get("total_discovered") or 0) + batch_saved,
        "total_classified": job.get("total_classified") or 0,
        "total_skipped": (job.get("total_skipped") or 0) + batch_skipped,
        "total_failed": (job.get("total_failed") or 0) + batch_failed,
        "next_page_token": next_page_token,
        "history_id": latest_history_id,
        "status": new_status,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    db.table("scan_jobs").update(totals).eq("id", job["id"]).execute()

    if latest_history_id:
        db.table("luna_profiles").update(
            {
                "history_id": latest_history_id,
                "last_sync_at": datetime.now(timezone.utc).isoformat(),
                "sync_status": "SYNCED",
                "sync_error": None,
            }
        ).eq("platform", "gmail").eq("account_key", resolved_key).execute()

    return {
        "job_id": job["id"],
        "account_key": resolved_key,
        "folder": clean_folder,
        "status": new_status,
        "has_more": bool(next_page_token),
        "batch": {
            "processed": batch_processed,
            "saved_metadata": batch_saved,
            "classified": 0,
            "skipped": batch_skipped,
            "failed": batch_failed,
        },
        **totals,
        "errors": errors,
    }


def classify_pending_gmail(
    batch_size: int = 15, account_key: str | None = None
) -> dict:
    """Classify PENDING metadata-first Gmail rows in quota-aware batches."""
    if not 1 <= batch_size <= 50:
        raise ValueError("batch_size must be between 1 and 50.")

    db = _require_supabase()
    service, resolved_key = get_gmail_service(account_key=account_key)
    label_cache = _fetch_label_map(service)
    retention_days = _get_retention_days()

    pending_rows = (
        db.table("messages")
        .select("*")
        .eq("platform", "gmail")
        .eq("account_key", resolved_key)
        .eq("classification_status", "PENDING")
        .order("received_at", desc=True)
        .limit(batch_size)
        .execute()
        .data
        or []
    )

    classified = 0
    failed = 0
    quota_paused = False
    now = datetime.now(timezone.utc)
    errors = []

    for index, row in enumerate(pending_rows):
        folder = row.get("folder") or "INBOX"
        email_input = {
            "external_id": row.get("external_id", ""),
            "sender_name": row.get("sender_name", ""),
            "sender_handle": row.get("sender_handle", ""),
            "title": row.get("title", ""),
            "snippet": row.get("snippet", ""),
            "received_at": row.get("received_at", ""),
            "headers": {},
        }
        try:
            decision = classify_message(email_input)
            is_cleanup_blocked = folder in {"SENT", "SPAM", "TRASH"}
            deletion_eligible = bool(
                decision.get("deletion_eligible", False) and not is_cleanup_blocked
            )
            priority = decision.get("suggested_priority", "LOW")
            updates = {
                "category": decision["primary_category"],
                "subcategory": decision.get("subcategory"),
                "secondary_labels": decision.get("secondary_labels", []),
                "ai_summary": decision.get("ai_summary", ""),
                "confidence": decision.get("confidence"),
                "reasoning": decision.get("reasoning", ""),
                "action_required": bool(decision.get("action_required", False)),
                "deadline": decision.get("deadline"),
                "suggested_action": decision.get("suggested_action", ""),
                "priority": priority,
                "urgency_score": PRIORITY_TO_URGENCY.get(priority, 2),
                "classification_status": "CLASSIFIED",
                "deletion_eligible": deletion_eligible,
                "deletion_status": "PENDING_REVIEW" if deletion_eligible else "NONE",
                "deletion_scheduled_at": (
                    (now + timedelta(days=retention_days)).isoformat()
                    if deletion_eligible
                    else None
                ),
            }

            if folder not in {"SPAM", "TRASH"} and row.get("external_id"):
                apply_classification_labels(
                    service, row["external_id"], decision, label_cache
                )

            db.table("messages").update(updates).eq("id", row["id"]).execute()
            create_reminder_if_needed(row["id"], decision)
            classified += 1

            # Quota-aware spacing when Gemini LLM was invoked
            if "Heuristic" not in str(decision.get("reasoning", "")) and index < len(pending_rows) - 1:
                time.sleep(0.25)
        except Exception as exc:
            msg_str = str(exc).upper()
            if "429" in msg_str or "RESOURCE_EXHAUSTED" in msg_str:
                quota_paused = True
                errors.append({"message_id": row["id"], "error": str(exc)})
                break
            failed += 1
            errors.append({"message_id": row["id"], "error": str(exc)})
            db.table("messages").update({"classification_status": "FAILED"}).eq(
                "id", row["id"]
            ).execute()

    if classified > 0 or failed > 0:
        log_audit(
            action_type="BATCH_CLASSIFIED",
            target_summary=f"Classified {classified}/{len(pending_rows)} pending emails",
            reasoning="Quota-aware batch classification over synced metadata.",
            account_key=resolved_key,
            details={"classified": classified, "failed": failed, "quota_paused": quota_paused},
        )

    return {
        "account_key": resolved_key,
        "attempted": len(pending_rows),
        "classified": classified,
        "failed": failed,
        "quota_paused": quota_paused,
        "errors": errors,
    }


def trash_gmail_message(external_id: str, account_key: str | None = None) -> dict:
    """Move a Gmail message to Trash (reversible; never permanently deletes)."""
    service, _ = get_gmail_service(account_key=account_key)
    return (
        service.users()
        .messages()
        .trash(userId="me", id=external_id)
        .execute()
    )


def restore_gmail_message(external_id: str, account_key: str | None = None) -> dict:
    """Restore a Gmail message from Trash back to the mailbox."""
    service, _ = get_gmail_service(account_key=account_key)
    return (
        service.users()
        .messages()
        .untrash(userId="me", id=external_id)
        .execute()
    )


def get_latest_scan_status(
    account_key: str | None = None, folder: str | None = None
) -> dict | None:
    """Return the most recent Gmail scan_jobs row for a specific or active account."""
    db = _require_supabase()
    target_key = account_key.strip() if account_key is not None else None
    if target_key is None:
        active = get_active_profile("gmail")
        target_key = active.get("account_key") if active else None

    if not target_key:
        return None

    try:
        q = (
            db.table("scan_jobs")
            .select("*")
            .eq("platform", "gmail")
            .eq("account_key", target_key)
        )
        if folder and folder.upper() in FOLDER_QUERIES:
            q = q.eq("folder", folder.upper())
        res = q.order("started_at", desc=True).limit(1).execute()
    except Exception as exc:
        if is_missing_schema_exception(exc):
            raise SchemaIncompleteError(["scan_jobs.account_key"]) from exc
        raise

    row = res.data[0] if res.data else None
    if row and row.get("account_key") == target_key:
        return row
    return None


def handle_cleanup_decision(message_id: str, action: str) -> dict:
    """Apply APPROVE (trash), REJECT, or KEEP decision on an eligible classified email."""
    db = _require_supabase()
    res = (
        db.table("messages")
        .select("*")
        .eq("id", message_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise LookupError(f"Message {message_id} not found.")

    msg = res.data[0]
    account_key = msg.get("account_key")

    if action == "APPROVE":
        if msg.get("folder") == "SENT":
            raise ValueError("Sent mail cannot be trashed by cleanup.")
        if msg.get("classification_status") == "PENDING":
            raise ValueError("Unclassified mail cannot be trashed before classification.")
        if msg.get("platform") == "gmail" and msg.get("external_id"):
            trash_gmail_message(msg["external_id"], account_key=account_key)
        updates = {
            "deletion_status": "TRASHED",
            "deletion_eligible": False,
            "keep_permanent": False,
        }
        audit_action = "CLEANUP_APPROVED_TRASHED"
        was_overridden = False
        reason = "User approved commercial cleanup; moved message to Gmail Trash."
    elif action == "REJECT":
        updates = {
            "deletion_status": "REJECTED",
            "deletion_eligible": False,
        }
        audit_action = "CLEANUP_REJECTED"
        was_overridden = True
        reason = "User rejected commercial cleanup recommendation."
    elif action == "KEEP":
        updates = {
            "deletion_status": "REJECTED",
            "deletion_eligible": False,
            "keep_permanent": True,
            "deletion_scheduled_at": None,
        }
        audit_action = "CLEANUP_KEPT_PERMANENT"
        was_overridden = True
        reason = "User marked email as keep permanent."
    else:
        raise ValueError(f"Unsupported cleanup action: {action}")

    updated = (
        db.table("messages")
        .update(updates)
        .eq("id", message_id)
        .execute()
    )
    log_audit(
        action_type=audit_action,
        target_summary=msg.get("ai_summary") or msg.get("title", "Email"),
        reasoning=reason,
        account_key=account_key,
        message_id=message_id,
        was_overridden=was_overridden,
        details={"action": action, "external_id": msg.get("external_id")},
    )
    return updated.data[0] if updated.data else {"id": message_id, **updates}


def handle_cleanup_restore(message_id: str) -> dict:
    """Untrash a Gmail message and mark it permanently kept in Supabase."""
    db = _require_supabase()
    res = (
        db.table("messages")
        .select("*")
        .eq("id", message_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise LookupError(f"Message {message_id} not found.")

    msg = res.data[0]
    account_key = msg.get("account_key")
    if msg.get("platform") == "gmail" and msg.get("external_id"):
        restore_gmail_message(msg["external_id"], account_key=account_key)

    updates = {
        "deletion_status": "RESTORED",
        "deletion_eligible": False,
        "keep_permanent": True,
        "deletion_scheduled_at": None,
    }
    updated = (
        db.table("messages")
        .update(updates)
        .eq("id", message_id)
        .execute()
    )
    log_audit(
        action_type="CLEANUP_RESTORED",
        target_summary=msg.get("ai_summary") or msg.get("title", "Email"),
        reasoning="User restored trashed message from Gmail Trash.",
        account_key=account_key,
        message_id=message_id,
        was_overridden=True,
        details={"external_id": msg.get("external_id")},
    )
    return updated.data[0] if updated.data else {"id": message_id, **updates}


def _count_messages(
    account_keys: list[str] | None = None,
    platform: str | None = None,
    **filters,
) -> int:
    db = _require_supabase()
    q = db.table("messages").select("id", count="exact", head=True)
    if platform in {"gmail", "telegram"}:
        q = q.eq("platform", platform)
    if account_keys:
        if len(account_keys) == 1:
            q = q.eq("account_key", account_keys[0])
        else:
            q = q.in_("account_key", account_keys)
    for col, val in filters.items():
        if col == "deletion_scheduled_not_null" and val:
            q = q.not_.is_("deletion_scheduled_at", "null")
        elif col == "classified_only" and val:
            q = q.eq("classification_status", "CLASSIFIED")
        elif col == "not_sent" and val:
            q = q.not_.eq("folder", "SENT")
        else:
            q = q.eq(col, val)
    return q.execute().count or 0


def _count_telegram_dialogs(account_keys: list[str] | None = None, **filters) -> int:
    db = _require_supabase()
    q = db.table("telegram_dialogs").select("id", count="exact", head=True)
    if account_keys:
        if len(account_keys) == 1:
            q = q.eq("account_key", account_keys[0])
        else:
            q = q.in_("account_key", account_keys)
    for col, val in filters.items():
        q = q.eq(col, val)
    return q.execute().count or 0


def get_system_stats(
    account_keys: list[str] | None = None,
    platform: str | None = None,
    account_key: str | None = None,
) -> dict:
    """Aggregate category, group, folder, cleanup, and dialog metrics scoped to platform & account_key."""
    scoped_keys = list(
        dict.fromkeys(
            k.strip()
            for k in ([account_key] if account_key else []) + (account_keys or [])
            if k and k.strip()
        )
    ) or None

    total_messages = _count_messages(account_keys=scoped_keys, platform=platform)
    classified_count = _count_messages(
        account_keys=scoped_keys, platform=platform, classification_status="CLASSIFIED"
    )
    unclassified_count = _count_messages(
        account_keys=scoped_keys, platform=platform, classification_status="PENDING"
    )
    category_counts = {
        cat: _count_messages(
            account_keys=scoped_keys,
            platform=platform,
            category=cat,
            classified_only=True,
        )
        for cat in PRIMARY_CATEGORIES
    }
    group_counts = {
        grp: sum(category_counts.get(cat, 0) for cat in cats)
        for grp, cats in GMAIL_CATEGORY_GROUPS.items()
    }
    folder_counts = (
        {
            folder: _count_messages(
                account_keys=scoped_keys, platform="gmail", folder=folder
            )
            for folder in ("INBOX", "SENT", "SPAM", "TRASH")
        }
        if platform != "telegram"
        else {}
    )
    pending_deletions = _count_messages(
        account_keys=scoped_keys, platform=platform, deletion_status="PENDING_REVIEW"
    )
    approved_deletions = _count_messages(
        account_keys=scoped_keys, platform=platform, deletion_status="APPROVED"
    )
    scheduled_cleanups = _count_messages(
        account_keys=scoped_keys,
        platform=platform,
        deletion_status="PENDING_REVIEW",
        deletion_scheduled_not_null=True,
    )
    trashed_count = _count_messages(
        account_keys=scoped_keys, platform=platform, deletion_status="TRASHED"
    )

    latest_scan = None
    telegram_stats = None
    if platform == "telegram":
        telegram_stats = {
            "total_dialogs": _count_telegram_dialogs(account_keys=scoped_keys),
            "archived_count": _count_telegram_dialogs(
                account_keys=scoped_keys, is_archived=True
            ),
            "suggestion_counts": {
                s: _count_telegram_dialogs(account_keys=scoped_keys, suggestion=s)
                for s in ("Keep", "Review", "Leave")
            },
            "type_counts": {
                t: _count_telegram_dialogs(account_keys=scoped_keys, display_type=t)
                for t in ("Group", "Channel", "Bot", "Person")
            },
        }
    else:
        if scoped_keys and len(scoped_keys) == 1:
            latest_scan = get_latest_scan_status(account_key=scoped_keys[0])
        elif scoped_keys:
            db = _require_supabase()
            try:
                res = (
                    db.table("scan_jobs")
                    .select("*")
                    .eq("platform", "gmail")
                    .in_("account_key", scoped_keys)
                    .order("started_at", desc=True)
                    .limit(1)
                    .execute()
                )
                candidate = res.data[0] if res.data else None
                if candidate and candidate.get("account_key") in scoped_keys:
                    latest_scan = candidate
            except Exception as exc:
                if is_missing_schema_exception(exc):
                    raise SchemaIncompleteError(["scan_jobs.account_key"]) from exc
                raise
        else:
            latest_scan = get_latest_scan_status()

    scan_failures = latest_scan.get("total_failed", 0) if latest_scan else 0

    return {
        "total_messages": total_messages,
        "classified_count": classified_count,
        "unclassified_count": unclassified_count,
        "category_counts": category_counts,
        "group_counts": group_counts,
        "folder_counts": folder_counts,
        "pending_deletions": pending_deletions,
        "approved_deletions": approved_deletions,
        "scheduled_cleanups": scheduled_cleanups,
        "trashed_count": trashed_count,
        "scan_failures": scan_failures,
        "latest_scan": latest_scan,
        "telegram_stats": telegram_stats,
    }
