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
