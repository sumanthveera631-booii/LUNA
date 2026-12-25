from datetime import datetime, timezone
from pathlib import Path
import re

from app.db.supabase_client import supabase

BACKEND_DIR = Path(__file__).resolve().parents[2]
PROFILES_DIR = BACKEND_DIR / "profiles"
GMAIL_PROFILES_DIR = PROFILES_DIR / "gmail"
TELEGRAM_PROFILES_DIR = PROFILES_DIR / "telegram"


def _require_supabase():
    if supabase is None:
        raise RuntimeError("Supabase client is not configured.")
    return supabase


def ensure_profile_dirs() -> None:
    """Ensure local isolated profile directories exist."""
    GMAIL_PROFILES_DIR.mkdir(parents=True, exist_ok=True)
    TELEGRAM_PROFILES_DIR.mkdir(parents=True, exist_ok=True)


def sanitize_account_key(account_key: str) -> str:
    """Normalize an account key for safe local filenames."""
    return re.sub(r"[^a-zA-Z0-9._-]+", "_", account_key.strip().lower())


def get_gmail_token_path(email: str) -> Path:
    ensure_profile_dirs()
    return GMAIL_PROFILES_DIR / f"token_{sanitize_account_key(email)}.json"


def get_telegram_session_path(account_key: str) -> Path:
    ensure_profile_dirs()
    return TELEGRAM_PROFILES_DIR / f"tg_{sanitize_account_key(account_key)}.session"


def _sync_active_setting(platform: str, value: str | None) -> None:
    db = _require_supabase()
    field = "active_gmail_email" if platform == "gmail" else "active_telegram_handle"
    db.table("luna_settings").upsert(
        {
            "id": 1,
            field: value,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
    ).execute()


def register_profile(
    platform: str,
    account_key: str,
    display_name: str,
    token_ref: str,
    activate: bool = True,
) -> dict:
    """Create or update a profile in luna_profiles and optionally activate it."""
    if platform not in {"gmail", "telegram"}:
        raise ValueError(f"Unsupported platform: {platform}")

    db = _require_supabase()
    if activate:
        db.table("luna_profiles").update({"is_active": False}).eq(
            "platform", platform
        ).execute()

    existing = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .eq("account_key", account_key)
        .limit(1)
        .execute()
    )

    if existing.data:
        res = (
            db.table("luna_profiles")
            .update(
                {
                    "display_name": display_name,
                    "token_ref": token_ref,
                    "is_active": activate,
                }
            )
            .eq("id", existing.data[0]["id"])
            .execute()
        )
        saved = res.data[0]
    else:
        res = (
            db.table("luna_profiles")
            .insert(
                {
                    "platform": platform,
                    "account_key": account_key,
                    "display_name": display_name,
                    "token_ref": token_ref,
                    "is_active": activate,
                }
            )
            .execute()
        )
        saved = res.data[0]

    if activate:
        _sync_active_setting(
            platform, account_key if platform == "gmail" else display_name
        )

    return saved


def list_profiles() -> dict:
    """Return all saved Gmail and Telegram profiles plus active selections."""
    db = _require_supabase()
    rows = (
        db.table("luna_profiles")
        .select("*")
        .order("created_at", desc=False)
        .execute()
        .data
        or []
    )
    gmail_rows = [r for r in rows if r.get("platform") == "gmail"]
    telegram_rows = [r for r in rows if r.get("platform") == "telegram"]

    active_gmail = next(
        (r for r in gmail_rows if r.get("is_active")),
        gmail_rows[0] if gmail_rows else None,
    )
    active_telegram = next(
        (r for r in telegram_rows if r.get("is_active")),
        telegram_rows[0] if telegram_rows else None,
    )

    return {
        "gmail": gmail_rows,
        "telegram": telegram_rows,
        "active_gmail": active_gmail,
        "active_telegram": active_telegram,
    }


def get_active_profile(platform: str) -> dict | None:
    """Return the active profile row for a platform, or the first saved one."""
    db = _require_supabase()
    active = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .eq("is_active", True)
        .limit(1)
        .execute()
    )
    if active.data:
        return active.data[0]

    fallback = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .order("created_at", desc=False)
        .limit(1)
        .execute()
    )
    return fallback.data[0] if fallback.data else None


def get_profile(platform: str, account_key: str) -> dict | None:
    """Look up a specific saved profile by (platform, account_key) without fallback."""
    if platform not in {"gmail", "telegram"}:
        raise ValueError(f"Unsupported platform: {platform}")

    clean_key = account_key.strip()
    if not clean_key:
        return None

    db = _require_supabase()
    res = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .eq("account_key", clean_key)
        .limit(1)
        .execute()
    )
    return res.data[0] if res.data else None


def resolve_profile(platform: str, account_key: str | None = None) -> dict | None:
    """Resolve an explicit profile (raising LookupError if missing) or the active profile."""
    if account_key is not None:
        profile = get_profile(platform, account_key)
        if profile is None:
            raise LookupError(f"Profile {platform}:{account_key} not found.")
        return profile
    return get_active_profile(platform)


def set_active_profile(platform: str, account_key: str) -> dict:
    """Switch the active profile for Gmail or Telegram."""
    if platform not in {"gmail", "telegram"}:
        raise ValueError(f"Unsupported platform: {platform}")

    db = _require_supabase()
    target = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .eq("account_key", account_key)
        .limit(1)
        .execute()
    )
    if not target.data:
        raise LookupError(f"Profile {platform}:{account_key} not found.")

    db.table("luna_profiles").update({"is_active": False}).eq(
        "platform", platform
    ).execute()
    updated = (
        db.table("luna_profiles")
        .update({"is_active": True})
        .eq("id", target.data[0]["id"])
        .execute()
    )
    row = updated.data[0]

    _sync_active_setting(
        platform,
        account_key if platform == "gmail" else (row.get("display_name") or account_key),
    )

    db.table("audit_logs").insert(
        {
            "platform": platform,
            "account_key": account_key,
            "action_type": "SWITCHED_PROFILE",
            "action": "SWITCHED_PROFILE",
            "target_summary": row.get("display_name") or account_key,
            "reasoning": f"Activated {platform} profile {account_key}.",
            "was_overridden": False,
            "details": {"platform": platform, "account_key": account_key},
        }
    ).execute()
    return row


def delete_profile(platform: str, account_key: str) -> dict:
    """Remove a profile from luna_profiles and delete its local token/session file."""
    if platform not in {"gmail", "telegram"}:
        raise ValueError(f"Unsupported platform: {platform}")

    db = _require_supabase()
    res = (
        db.table("luna_profiles")
        .select("*")
        .eq("platform", platform)
        .eq("account_key", account_key)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise LookupError(f"Profile {platform}:{account_key} not found.")

    row = res.data[0]
    token_ref = row.get("token_ref")
    if token_ref:
        ref_path = Path(token_ref)
        if not ref_path.is_absolute():
            ref_path = BACKEND_DIR / ref_path
        for candidate in (
            [
                ref_path,
                Path(f"{ref_path}-journal"),
                Path(f"{ref_path}-wal"),
                Path(f"{ref_path}-shm"),
            ]
            if platform == "telegram"
            else [ref_path]
        ):
            try:
                candidate.unlink(missing_ok=True)
            except PermissionError:
                pass

    db.table("luna_profiles").delete().eq("id", row["id"]).execute()

    if row.get("is_active"):
        remaining = (
            db.table("luna_profiles")
            .select("*")
            .eq("platform", platform)
            .order("created_at", desc=False)
            .limit(1)
            .execute()
        )
        if remaining.data:
            set_active_profile(platform, remaining.data[0]["account_key"])
        else:
            _sync_active_setting(platform, None)

    db.table("audit_logs").insert(
        {
            "platform": platform,
            "account_key": account_key,
            "action_type": "DELETED_PROFILE",
            "action": "DELETED_PROFILE",
            "target_summary": row.get("display_name") or account_key,
            "reasoning": f"Removed {platform} profile {account_key}.",
            "was_overridden": False,
            "details": {"platform": platform, "account_key": account_key},
        }
    ).execute()

    return {"status": "deleted", "platform": platform, "account_key": account_key}
