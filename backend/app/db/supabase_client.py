from supabase import Client, create_client
from app.config import SUPABASE_SERVICE_KEY, SUPABASE_URL

supabase: Client | None = (
    create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    if SUPABASE_URL and SUPABASE_SERVICE_KEY
    else None
)


def check_db_connection() -> bool:
    """Verify Supabase PostgreSQL connectivity by querying audit_logs."""
    if supabase is None:
        return False
    try:
        supabase.table("audit_logs").select("id").limit(1).execute()
        return True
    except Exception:
        return False
