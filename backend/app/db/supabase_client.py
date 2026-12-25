import logging

from supabase import Client, create_client
from app.config import SUPABASE_SERVICE_KEY, SUPABASE_URL

logger = logging.getLogger(__name__)

supabase: Client | None = None
supabase_init_error: str | None = None

if SUPABASE_URL and SUPABASE_SERVICE_KEY:
    try:
        supabase = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    except Exception as exc:
        supabase_init_error = str(exc)
        logger.warning("Failed to initialize Supabase client: %s", exc)


def check_db_connection() -> bool:
    """Verify Supabase PostgreSQL connectivity by querying audit_logs."""
    if supabase is None:
        return False
    try:
        supabase.table("audit_logs").select("id").limit(1).execute()
        return True
    except Exception:
        return False


def get_existing_external_ids(
    db, platform: str, external_ids: list[str], account_key: str
) -> set[str]:
    """Return existing external_ids for (platform, account_key) in a single batched .in_() query."""
    clean_ids = list(dict.fromkeys(str(eid) for eid in external_ids if eid))
    if not clean_ids:
        return set()

    res = (
        db.table("messages")
        .select("external_id")
        .eq("platform", platform)
        .eq("account_key", account_key)
        .in_("external_id", clean_ids)
        .execute()
    )
    return {
        str(row["external_id"])
        for row in (res.data or [])
        if row.get("external_id")
    }
