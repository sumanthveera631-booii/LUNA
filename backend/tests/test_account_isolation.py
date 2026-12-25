from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
import sys

from fastapi.testclient import TestClient
# pyrefly: ignore[missing-import]
import pytest

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import main as app_main  # noqa: E402
from app import scheduler as app_scheduler  # noqa: E402
from app.connectors import gmail_client, profile_manager, telegram_client  # noqa: E402
from app.db import schema_guard, supabase_client  # noqa: E402


class FakeResponse:
    def __init__(self, data=None, count=None):
        self.data = data if data is not None else []
        self.count = count


class FakeNotFilter:
    def __init__(self, query):
        self._query = query

    def is_(self, col: str, val):
        if val == "null":
            self._query._filters.append(lambda row: row.get(col) is not None)
        else:
            self._query._filters.append(lambda row: row.get(col) != val)
        return self._query

    def eq(self, col: str, val):
        self._query._filters.append(lambda row: row.get(col) != val)
        return self._query


class FakeQuery:
    def __init__(self, db: "FakeSupabase", table_name: str):
        self._db = db
        self._table = table_name
        self._op = "select"
        self._payload = None
        self._count_mode = None
        self._head = False
        self._filters = []
        self._order = None
        self._limit = None
        self.not_ = FakeNotFilter(self)

    def select(self, cols="*", count=None, head=False):
        self._op = "select"
        self._count_mode = count
        self._head = head
        self._db.query_log.append(
            {"table": self._table, "op": "select", "cols": cols, "in_calls": 0}
        )
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = deepcopy(payload)
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = deepcopy(payload)
        return self

    def upsert(self, payload, on_conflict=None):
        self._op = "upsert"
        self._payload = deepcopy(payload)
        self._on_conflict = (
            [c.strip() for c in on_conflict.split(",") if c.strip()]
            if on_conflict
            else None
        )
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col: str, val):
        self._filters.append(lambda row: row.get(col) == val)
        return self

    def in_(self, col: str, values):
        allowed = set(values)
        if self._db.query_log and self._db.query_log[-1]["table"] == self._table:
            self._db.query_log[-1]["in_calls"] += 1
        self._db.in_queries.append(
            {"table": self._table, "col": col, "values": list(values)}
        )
        self._filters.append(lambda row: row.get(col) in allowed)
        return self

    def order(self, col: str, desc: bool = False):
        self._order = (col, desc)
        return self

    def limit(self, count: int):
        self._limit = count
        return self

    def _matches(self, row: dict) -> bool:
        return all(fn(row) for fn in self._filters)

    def execute(self) -> FakeResponse:
        rows = self._db.tables.setdefault(self._table, [])

        if self._op == "insert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            inserted = []
            for item in items:
                record = deepcopy(item)
                record.setdefault("id", self._db.next_id(self._table))
                record.setdefault("created_at", datetime.now(timezone.utc).isoformat())
                rows.append(record)
                inserted.append(deepcopy(record))
            return FakeResponse(data=inserted)

        if self._op == "update":
            updated = []
            for row in rows:
                if self._matches(row):
                    row.update(deepcopy(self._payload))
                    updated.append(deepcopy(row))
            return FakeResponse(data=updated)

        if self._op == "upsert":
            items = self._payload if isinstance(self._payload, list) else [self._payload]
            upserted = []
            conflict_cols = getattr(self, "_on_conflict", None) or ["id"]
            for item in items:
                record = deepcopy(item)
                existing = next(
                    (
                        r
                        for r in rows
                        if all(
                            record.get(col) is not None and r.get(col) == record.get(col)
                            for col in conflict_cols
                        )
                    ),
                    None,
                )
                if existing is not None:
                    existing.update(record)
                    upserted.append(deepcopy(existing))
                else:
                    record.setdefault("id", self._db.next_id(self._table))
                    record.setdefault("created_at", datetime.now(timezone.utc).isoformat())
                    rows.append(record)
                    upserted.append(deepcopy(record))
            return FakeResponse(data=upserted)

        if self._op == "delete":
            kept = []
            deleted = []
            for row in rows:
                if self._matches(row):
                    deleted.append(deepcopy(row))
                else:
                    kept.append(row)
            self._db.tables[self._table] = kept
            return FakeResponse(data=deleted)

        matched = [deepcopy(r) for r in rows if self._matches(r)]
        if self._order is not None:
            col, desc = self._order
            matched.sort(key=lambda r: str(r.get(col) or ""), reverse=desc)
        total_count = len(matched)
        if self._limit is not None:
            matched = matched[: self._limit]
        if self._head:
            return FakeResponse(data=[], count=total_count)
        return FakeResponse(data=matched, count=total_count if self._count_mode == "exact" else None)


class FakeSupabase:
    def __init__(self, initial_tables: dict | None = None):
        self.tables = deepcopy(initial_tables or {})
        self.query_log = []
        self.in_queries = []
        self._seq = 0

    def next_id(self, table_name: str) -> str:
        self._seq += 1
        return f"{table_name}-{self._seq}"

    def table(self, name: str) -> FakeQuery:
        return FakeQuery(self, name)


class FakeGmailService:
    def __init__(self, pages_by_token: dict, messages_by_id: dict):
        self.pages_by_token = pages_by_token
        self.messages_by_id = messages_by_id
        self.list_calls = []
        self.modified_ids = []
        self._labels = [{"id": "STARRED", "name": "STARRED"}]

    def users(self):
        return self

    def labels(self):
        service = self

        class LabelsResource:
            def list(self, userId="me"):
                return SimpleNamespace(execute=lambda: {"labels": list(service._labels)})

            def create(self, userId="me", body=None):
                new_label = {"id": f"lbl-{len(service._labels)}", "name": body["name"]}
                service._labels.append(new_label)
                return SimpleNamespace(execute=lambda: new_label)

        return LabelsResource()

    def messages(self):
        service = self

        class MessagesResource:
            def list(self, userId="me", q="", maxResults=10, pageToken=None, includeSpamTrash=False):
                service.list_calls.append(
                    {
                        "q": q,
                        "maxResults": maxResults,
                        "pageToken": pageToken,
                        "includeSpamTrash": includeSpamTrash,
                    }
                )
                payload = service.pages_by_token.get(pageToken, {"messages": []})
                return SimpleNamespace(execute=lambda: deepcopy(payload))

            def get(self, userId="me", id="", format="metadata", metadataHeaders=None):
                msg = service.messages_by_id[id]
                return SimpleNamespace(execute=lambda: deepcopy(msg))

            def modify(self, userId="me", id="", body=None):
                service.modified_ids.append((id, body))
                return SimpleNamespace(execute=lambda: {"id": id})

            def trash(self, userId="me", id=""):
                service.modified_ids.append((id, {"trash": True}))
                return SimpleNamespace(execute=lambda: {"id": id})

        return MessagesResource()


class FakeTelegramClient:
    def __init__(self, account_id: str, dialogs=None):
        self.account_id = account_id
        self.dialogs = dialogs or []
        self.deleted_dialog_ids = []
        self.disconnected = False

    async def get_me(self):
        return SimpleNamespace(id=int(self.account_id), first_name="Test", last_name="", username="tester")

    async def get_dialogs(self, limit=15):
        return list(self.dialogs[:limit])

    async def iter_dialogs(self):
        for dialog in self.dialogs:
            yield dialog

    async def get_messages(self, entity, limit=5):
        return [SimpleNamespace(message="Check this update")]

    async def delete_dialog(self, dialog_id: int):
        self.deleted_dialog_ids.append(int(dialog_id))

    async def disconnect(self):
        self.disconnected = True


def _sample_decision(category="NEWSLETTERS", subcategory="Tech"):
    return {
        "primary_category": category,
        "subcategory": subcategory,
        "secondary_labels": [],
        "ai_summary": "Sample summary",
        "confidence": 0.91,
        "reasoning": "Sample reasoning",
        "action_required": False,
        "deadline": None,
        "suggested_priority": "LOW",
        "suggested_action": "Review later",
        "deletion_eligible": False,
    }


def _make_gmail_raw(msg_id: str, subject: str, label_ids=None):
    return {
        "id": msg_id,
        "historyId": "9001",
        "snippet": f"Snippet for {subject}",
        "labelIds": label_ids if label_ids is not None else ["INBOX", "UNREAD"],
        "internalDate": "1760000000000",
        "payload": {
            "headers": [
                {"name": "From", "value": "Sender <sender@example.com>"},
                {"name": "Subject", "value": subject},
                {"name": "Date", "value": "Mon, 20 Oct 2026 10:00:00 +0000"},
            ]
        },
    }


@pytest.fixture()
def isolated_env(monkeypatch):
    fake_db = FakeSupabase(
        {
            "luna_profiles": [
                {
                    "id": "prof-g1",
                    "platform": "gmail",
                    "account_key": "alpha@gmail.com",
                    "display_name": "alpha@gmail.com",
                    "token_ref": "profiles/gmail/token_alpha_gmail.com.json",
                    "is_active": True,
                },
                {
                    "id": "prof-g2",
                    "platform": "gmail",
                    "account_key": "beta@gmail.com",
                    "display_name": "beta@gmail.com",
                    "token_ref": "profiles/gmail/token_beta_gmail.com.json",
                    "is_active": False,
                },
                {
                    "id": "prof-t1",
                    "platform": "telegram",
                    "account_key": "1001",
                    "display_name": "TG One",
                    "token_ref": "profiles/telegram/tg_1001.session",
                    "is_active": True,
                },
                {
                    "id": "prof-t2",
                    "platform": "telegram",
                    "account_key": "1002",
                    "display_name": "TG Two",
                    "token_ref": "profiles/telegram/tg_1002.session",
                    "is_active": False,
                },
            ],
            "luna_settings": [
                {"id": 1, "auto_cleanup_enabled": False, "commercial_retention_days": 90}
            ],
            "scan_jobs": [
                {
                    "id": "legacy-job",
                    "platform": "gmail",
                    "account_key": None,
                    "next_page_token": "legacy-token",
                    "status": "PAUSED",
                    "total_processed": 50,
                    "total_classified": 45,
                    "total_skipped": 0,
                    "total_failed": 9,
                    "started_at": "2026-10-01T00:00:00+00:00",
                    "updated_at": "2026-10-01T00:00:00+00:00",
                },
                {
                    "id": "alpha-job",
                    "platform": "gmail",
                    "account_key": "alpha@gmail.com",
                    "folder": "ALL",
                    "next_page_token": "alpha-page-2",
                    "status": "PAUSED",
                    "total_processed": 10,
                    "total_classified": 8,
                    "total_skipped": 1,
                    "total_failed": 2,
                    "started_at": "2026-10-05T00:00:00+00:00",
                    "updated_at": "2026-10-05T00:00:00+00:00",
                },
            ],
            "messages": [],
            "telegram_dialogs": [],
            "reminders": [],
            "audit_logs": [],
            "approval_queue": [],
        }
    )

    schema_guard.reset_schema_guard_for_tests()
    for mod in (
        supabase_client,
        schema_guard,
        profile_manager,
        gmail_client,
        telegram_client,
        app_scheduler,
        app_main,
    ):
        monkeypatch.setattr(mod, "supabase", fake_db)

    monkeypatch.setattr(app_main, "LUNA_API_SECRET", "")
    monkeypatch.setattr(app_main, "start_scheduler", lambda paused_jobs=None: None)
    monkeypatch.setattr(app_main, "stop_scheduler", lambda: None)
    return fake_db


def test_unknown_account_keys_return_404_without_fallback(isolated_env, monkeypatch):
    gmail_called = []
    tg_called = []

    def fail_if_gmail_called(account_key=None):
        if account_key is None or account_key in {"alpha@gmail.com", "beta@gmail.com"}:
            raise AssertionError(f"Should not have resolved Gmail profile for unknown key: {account_key}")
        profile_manager.resolve_profile("gmail", account_key)
        gmail_called.append(account_key)

    async def fail_if_tg_called(account_key=None):
        if account_key is not None:
            profile_manager.resolve_profile("telegram", account_key)
        tg_called.append(account_key)
        raise AssertionError("Should not connect Telegram on unknown key")

    monkeypatch.setattr(gmail_client, "get_gmail_service", fail_if_gmail_called)
    monkeypatch.setattr(telegram_client, "get_telegram_client", fail_if_tg_called)

    with TestClient(app_main.app) as client:
        assert client.post("/api/triage/gmail?account_key=unknown@gmail.com").status_code == 404
        assert client.post("/api/scan/gmail/historical?account_key=unknown@gmail.com").status_code == 404
        assert client.get("/api/scan/status?account_key=unknown@gmail.com").status_code == 404
        assert client.post("/api/triage/telegram?account_key=999999").status_code == 404
        assert client.get("/api/telegram/entities?account_key=999999").status_code == 404
        assert client.post(
            "/api/telegram/bulk-leave",
            json={"dialog_ids": [123], "account_key": "999999"},
        ).status_code == 404
        assert client.post(
            "/api/telegram/bulk-leave",
            json={"dialog_ids": [], "account_key": "999999"},
        ).status_code == 404

    assert gmail_called == []
    assert tg_called == []


def test_scan_jobs_and_stats_scoped_by_account_never_resume_legacy(isolated_env, monkeypatch):
    beta_service = FakeGmailService(
        pages_by_token={
            None: {
                "messages": [{"id": "g-1"}, {"id": "g-2"}],
                "nextPageToken": "beta-page-2",
            }
        },
        messages_by_id={
            "g-1": _make_gmail_raw("g-1", "Beta Welcome"),
            "g-2": _make_gmail_raw("g-2", "Beta Update"),
        },
    )
    alpha_service = FakeGmailService(
        pages_by_token={
            "alpha-page-2": {"messages": [{"id": "g-a2"}]},
        },
        messages_by_id={
            "g-a2": _make_gmail_raw("g-a2", "Alpha Page 2"),
        },
    )

    def fake_get_gmail_service(account_key=None):
        profile = profile_manager.resolve_profile("gmail", account_key)
        resolved = profile["account_key"]
        return (beta_service if resolved == "beta@gmail.com" else alpha_service), resolved

    monkeypatch.setattr(gmail_client, "get_gmail_service", fake_get_gmail_service)
    monkeypatch.setattr(gmail_client, "classify_message", lambda _: _sample_decision())

    with TestClient(app_main.app) as client:
        # Before scanning beta, scan status must be IDLE (never alpha's or legacy job).
        beta_status_before = client.get("/api/scan/status?account_key=beta@gmail.com")
        assert beta_status_before.status_code == 200
        assert beta_status_before.json()["status"] == "IDLE"

        # Scanning beta creates a fresh job stamped with beta@gmail.com (ignores legacy PAUSED job).
        beta_scan = client.post("/api/scan/gmail/historical?batch_size=10&account_key=beta@gmail.com")
        assert beta_scan.status_code == 200
        beta_payload = beta_scan.json()
        assert beta_payload["account_key"] == "beta@gmail.com"
        assert beta_payload["job_id"] not in {"legacy-job", "alpha-job"}
        assert beta_service.list_calls[0]["pageToken"] is None

        # Scanning alpha resumes alpha-job with alpha-page-2, leaving legacy-job untouched.
        alpha_scan = client.post("/api/scan/gmail/historical?batch_size=10&account_key=alpha@gmail.com")
        assert alpha_scan.status_code == 200
        assert alpha_scan.json()["job_id"] == "alpha-job"
        assert alpha_service.list_calls[0]["pageToken"] == "alpha-page-2"

        # Legacy job must remain untouched.
        legacy_row = next(j for j in isolated_env.tables["scan_jobs"] if j["id"] == "legacy-job")
        assert legacy_row["status"] == "PAUSED"
        assert legacy_row["next_page_token"] == "legacy-token"

        # Stats are scoped per account_key and never report legacy failures=9.
        beta_stats = client.get("/api/stats?platform=gmail&account_key=beta@gmail.com").json()
        assert beta_stats["total_messages"] == 2
        assert beta_stats["scan_failures"] == 0
        assert beta_stats["latest_scan"]["account_key"] == "beta@gmail.com"

        alpha_stats = client.get("/api/stats?platform=gmail&account_key=alpha@gmail.com").json()
        assert alpha_stats["total_messages"] == 1
        assert alpha_stats["scan_failures"] == 2
        assert alpha_stats["latest_scan"]["account_key"] == "alpha@gmail.com"

        tg_stats = client.get("/api/stats?platform=telegram&account_key=1002").json()
        assert tg_stats["latest_scan"] is None
        assert tg_stats["scan_failures"] == 0


def test_gmail_triage_batches_duplicate_check_with_single_in_query(isolated_env, monkeypatch):
    # Pre-seed duplicate for beta AND same external_id ("m-3") belonging to alpha.
    isolated_env.tables["messages"].extend(
        [
            {"id": "msg-b1", "platform": "gmail", "account_key": "beta@gmail.com", "external_id": "m-1", "category": "NEWSLETTERS"},
            {"id": "msg-b2", "platform": "gmail", "account_key": "beta@gmail.com", "external_id": "m-2", "category": "NEWSLETTERS"},
            {"id": "msg-a3", "platform": "gmail", "account_key": "alpha@gmail.com", "external_id": "m-3", "category": "NEWSLETTERS"},
        ]
    )

    beta_service = FakeGmailService(
        pages_by_token={
            None: {"messages": [{"id": "m-1"}, {"id": "m-2"}, {"id": "m-3"}, {"id": "m-4"}]}
        },
        messages_by_id={
            "m-3": _make_gmail_raw("m-3", "Only alpha had m-3"),
            "m-4": _make_gmail_raw("m-4", "Brand new m-4"),
        },
    )

    monkeypatch.setattr(
        gmail_client,
        "get_gmail_service",
        lambda account_key=None: (
            beta_service,
            profile_manager.resolve_profile("gmail", account_key)["account_key"],
        ),
    )
    classify_calls = []

    def fake_classify(msg):
        classify_calls.append(msg["external_id"])
        return _sample_decision()

    monkeypatch.setattr(gmail_client, "classify_message", fake_classify)

    with TestClient(app_main.app) as client:
        res = client.post("/api/triage/gmail?limit=10&account_key=beta@gmail.com")
        assert res.status_code == 200
        body = res.json()

    assert body["account_key"] == "beta@gmail.com"
    assert body["processed"] == 4
    assert body["skipped"] == 2
    assert classify_calls == ["m-3", "m-4"]

    msg_in_queries = [q for q in isolated_env.in_queries if q["table"] == "messages"]
    assert len(msg_in_queries) == 1
    assert msg_in_queries[0]["values"] == ["m-1", "m-2", "m-3", "m-4"]


def test_telegram_isolation_bulk_leave_and_batched_dedup(isolated_env, monkeypatch):
    # Pre-seed duplicate for 1002 and same external_id for 1001.
    isolated_env.tables["messages"].extend(
        [
            {"id": "tg-m1", "platform": "telegram", "account_key": "1002", "external_id": "tg_500_10", "category": "PERSONAL"},
            {"id": "tg-m2", "platform": "telegram", "account_key": "1001", "external_id": "tg_600_20", "category": "PERSONAL"},
        ]
    )

    d1 = SimpleNamespace(
        id=500, name="Existing Chat", unread_count=1,
        message=SimpleNamespace(id=10, message="hi"),
        entity=SimpleNamespace(bot=False, megagroup=False, username="existing"),
        is_channel=False, is_group=False,
        date=datetime(2026, 10, 20, tzinfo=timezone.utc),
    )
    d2 = SimpleNamespace(
        id=600, name="Crypto Signals VIP", unread_count=2,
        message=SimpleNamespace(id=20, message="bitcoin pump signals"),
        entity=SimpleNamespace(bot=False, megagroup=True, username="cryptovip"),
        is_channel=False, is_group=True,
        date=datetime(2026, 10, 20, tzinfo=timezone.utc),
    )

    clients_by_key = {
        "1001": FakeTelegramClient("1001", dialogs=[]),
        "1002": FakeTelegramClient("1002", dialogs=[d1, d2]),
    }

    async def fake_get_tg_client(account_key=None):
        profile = profile_manager.resolve_profile("telegram", account_key)
        key = profile["account_key"]
        return clients_by_key[key], key

    monkeypatch.setattr(telegram_client, "get_telegram_client", fake_get_tg_client)
    monkeypatch.setattr(telegram_client, "classify_message", lambda _: _sample_decision("PERSONAL", "Personal Conversations"))

    with TestClient(app_main.app) as client:
        ent_res = client.get("/api/telegram/entities?limit=50&account_key=1002")
        assert ent_res.status_code == 200
        assert ent_res.json()["account_key"] == "1002"
        assert ent_res.json()["smart_counts"]["TRADING_SPAM"] == 1

        triage_res = client.post("/api/triage/telegram?limit=15&account_key=1002")
        assert triage_res.status_code == 200
        triage_body = triage_res.json()
        assert triage_body["account_key"] == "1002"
        assert triage_body["skipped"] == 1
        assert triage_body["processed"] == 1

        leave_res = client.post(
            "/api/telegram/bulk-leave",
            json={"dialog_ids": [600], "account_key": "1002"},
        )
        assert leave_res.status_code == 200
        assert leave_res.json()["succeeded"] == [600]

    assert clients_by_key["1002"].deleted_dialog_ids == [600]
    assert clients_by_key["1001"].deleted_dialog_ids == []

    tg_in_queries = [q for q in isolated_env.in_queries if q["table"] == "messages"]
    assert len(tg_in_queries) == 1
    assert tg_in_queries[0]["values"] == ["tg_500_10", "tg_600_20"]


def test_missing_schema_reports_once_pauses_jobs_and_returns_503(
    isolated_env, monkeypatch, caplog
):
    paused_records = []

    class SchemaAwareFakeSupabase(FakeSupabase):
        def table(self, name: str):
            outer = self

            class ProbeQuery(FakeQuery):
                def execute(self):
                    if self._table == "telegram_dialogs":
                        raise RuntimeError("PGRST205: Could not find the table 'public.telegram_dialogs'")
                    if self._table == "scan_jobs" and "account_key" in str(self._select_cols or ""):
                        raise RuntimeError("42703: column scan_jobs.account_key does not exist")
                    if self._table == "messages" and "classification_status" in str(self._select_cols or ""):
                        raise RuntimeError("42703: column messages.classification_status does not exist")
                    return super().execute()

                def select(self, cols="*", count=None, head=False):
                    self._select_cols = cols
                    return super().select(cols, count=count, head=head)

            q = ProbeQuery(outer, name)
            q._select_cols = None
            return q

    broken_db = SchemaAwareFakeSupabase(isolated_env.tables)
    schema_guard.reset_schema_guard_for_tests()
    for mod in (supabase_client, schema_guard, app_main):
        monkeypatch.setattr(mod, "supabase", broken_db)

    monkeypatch.setattr(
        app_main,
        "start_scheduler",
        lambda paused_jobs=None: paused_records.append(list(paused_jobs or [])),
    )

    caplog.clear()
    with TestClient(app_main.app) as client:
        # Calling verify_database_schema again without force_log should NOT emit duplicate error logs
        schema_guard.verify_database_schema(broken_db)

        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["schema_ready"] is False
        assert "telegram_dialogs" in health.json()["missing_schema"]
        assert "scan_jobs.account_key" in health.json()["missing_schema"]
        assert "messages.classification_status" in health.json()["missing_schema"]

        for path in (
            "/api/telegram/entities",
            "/api/stats?platform=gmail",
            "/api/scan/status",
        ):
            res = client.get(path)
            assert res.status_code == 503
            body = res.json()
            assert body["error"] == "schema_incomplete"
            assert "002_luna_schema_sync.sql" in body["detail"]

        hist = client.post("/api/scan/gmail/historical")
        assert hist.status_code == 503

    assert paused_records and "poll_telegram_safe" in paused_records[0]
    assert "poll_new_emails" in paused_records[0]
    error_logs = [r for r in caplog.records if "startup schema check" in r.message]
    assert len(error_logs) == 1


def test_part_b_gmail_metadata_first_folders_and_cleanup_safety(isolated_env, monkeypatch):
    # Ensure Sent, Spam, Trash, Inbox metadata are synced first, then classified in batches,
    # and _run_commercial_cleanup_sync NEVER auto-trashes unapproved, Sent, or unclassified rows.
    raw_msgs = {
        "g-sent": _make_gmail_raw("g-sent", "My Sent Deal", label_ids=["SENT"]),
        "g-spam": _make_gmail_raw("g-spam", "Spam Promo", label_ids=["SPAM"]),
        "g-comm-unapproved": _make_gmail_raw("g-comm-unapproved", "Sale Promo", label_ids=["INBOX"]),
    }
    beta_service = FakeGmailService(
        pages_by_token={
            None: {
                "messages": [
                    {"id": "g-sent"},
                    {"id": "g-spam"},
                    {"id": "g-comm-unapproved"},
                ]
            }
        },
        messages_by_id=raw_msgs,
    )
    monkeypatch.setattr(
        gmail_client,
        "get_gmail_service",
        lambda account_key=None: (beta_service, "beta@gmail.com"),
    )
    monkeypatch.setattr(
        gmail_client,
        "classify_message",
        lambda msg: {
            **_sample_decision("COMMERCIAL", "Promotional Offers"),
            "confidence": 0.96,
            "deletion_eligible": True,
        },
    )

    with TestClient(app_main.app) as client:
        sync_res = client.post(
            "/api/scan/gmail/historical?batch_size=10&account_key=beta@gmail.com&folder=ALL"
        )
        assert sync_res.status_code == 200
        assert beta_service.list_calls[0]["includeSpamTrash"] is True

        # Metadata rows exist as PENDING; none should be classified yet.
        pending_rows = [
            m
            for m in isolated_env.tables["messages"]
            if m["account_key"] == "beta@gmail.com"
        ]
        assert len(pending_rows) == 3
        assert all(r["classification_status"] == "PENDING" for r in pending_rows)
        assert {r["folder"] for r in pending_rows} == {"SENT", "SPAM", "INBOX"}

        # Classify pending batch
        cls_res = client.post("/api/classify/gmail?batch_size=10&account_key=beta@gmail.com")
        assert cls_res.status_code == 200
        assert cls_res.json()["classified"] == 3

        sent_row = next(r for r in isolated_env.tables["messages"] if r["external_id"] == "g-sent")
        inbox_comm = next(
            r for r in isolated_env.tables["messages"] if r["external_id"] == "g-comm-unapproved"
        )
        assert sent_row["deletion_eligible"] is False
        assert inbox_comm["deletion_eligible"] is True
        assert inbox_comm["deletion_status"] == "PENDING_REVIEW"

    # Seed old approved commercial, old unapproved commercial, old SENT commercial, and old PENDING commercial
    old_ts = "2020-01-01T00:00:00+00:00"
    isolated_env.tables["luna_settings"][0]["auto_cleanup_enabled"] = True
    isolated_env.tables["messages"] = [
        {
            "id": "m-approved",
            "platform": "gmail",
            "account_key": "beta@gmail.com",
            "external_id": "ext-approved",
            "category": "COMMERCIAL",
            "folder": "INBOX",
            "classification_status": "CLASSIFIED",
            "deletion_eligible": True,
            "keep_permanent": False,
            "deletion_status": "APPROVED",
            "reminder_stage": 0,
            "created_at": old_ts,
        },
        {
            "id": "m-pending-review",
            "platform": "gmail",
            "account_key": "beta@gmail.com",
            "external_id": "ext-pending-review",
            "category": "COMMERCIAL",
            "folder": "INBOX",
            "classification_status": "CLASSIFIED",
            "deletion_eligible": True,
            "keep_permanent": False,
            "deletion_status": "PENDING_REVIEW",
            "reminder_stage": 0,
            "created_at": old_ts,
        },
        {
            "id": "m-sent-approved",
            "platform": "gmail",
            "account_key": "beta@gmail.com",
            "external_id": "ext-sent-approved",
            "category": "COMMERCIAL",
            "folder": "SENT",
            "classification_status": "CLASSIFIED",
            "deletion_eligible": False,
            "keep_permanent": False,
            "deletion_status": "APPROVED",
            "reminder_stage": 0,
            "created_at": old_ts,
        },
        {
            "id": "m-unclassified",
            "platform": "gmail",
            "account_key": "beta@gmail.com",
            "external_id": "ext-unclassified",
            "category": "COMMERCIAL",
            "folder": "INBOX",
            "classification_status": "PENDING",
            "deletion_eligible": False,
            "keep_permanent": False,
            "deletion_status": "APPROVED",
            "reminder_stage": 0,
            "created_at": old_ts,
        },
    ]
    trashed_ids = []
    monkeypatch.setattr(
        app_scheduler,
        "trash_gmail_message",
        lambda ext_id, account_key=None: trashed_ids.append((ext_id, account_key)),
    )
    cleanup_summary = app_scheduler._run_commercial_cleanup_sync()
    assert cleanup_summary["trashed"] == 1
    assert trashed_ids == [("ext-approved", "beta@gmail.com")]


def test_part_b_telegram_uncapped_dialogs_overrides_and_person_guard(isolated_env, monkeypatch):
    person_dialog = SimpleNamespace(
        id=701,
        name="Alice",
        unread_count=2,
        archived=True,
        message=SimpleNamespace(id=1, message="crypto profit guarantee maybe"),
        entity=SimpleNamespace(bot=False, megagroup=False, username="alice_dev"),
        is_channel=False,
        is_group=False,
        date=datetime(2026, 10, 21, tzinfo=timezone.utc),
    )
    group_dialog = SimpleNamespace(
        id=702,
        name="Signal VIP Room",
        unread_count=10,
        archived=False,
        message=SimpleNamespace(id=2, message="usdt pump signals"),
        entity=SimpleNamespace(bot=False, megagroup=True, username="signal_vip"),
        is_channel=False,
        is_group=True,
        date=datetime(2026, 10, 22, tzinfo=timezone.utc),
    )

    clients_by_key = {
        "1002": FakeTelegramClient("1002", dialogs=[person_dialog, group_dialog]),
    }

    async def fake_get_tg_client(account_key=None):
        key = account_key or "1002"
        return clients_by_key[key], key

    monkeypatch.setattr(telegram_client, "get_telegram_client", fake_get_tg_client)

    with TestClient(app_main.app) as client:
        res = client.get("/api/telegram/entities?account_key=1002")
        assert res.status_code == 200
        body = res.json()
        assert body["total"] == 2
        assert body["archived_count"] == 1
        person_ent = next(e for e in body["entities"] if e["id"] == 701)
        group_ent = next(e for e in body["entities"] if e["id"] == 702)
        assert person_ent["display_type"] == "Person"
        assert person_ent["suggestion"] != "Leave"
        assert group_ent["suggestion"] == "Leave"

        # Setting Leave on a Person must return 400
        bad_override = client.post(
            "/api/telegram/dialogs/701/suggestion",
            json={"account_key": "1002", "suggestion": "Leave"},
        )
        assert bad_override.status_code == 400

        # Overriding Group 702 -> Keep must persist across resync!
        ok_override = client.post(
            "/api/telegram/dialogs/702/suggestion",
            json={"account_key": "1002", "suggestion": "Keep", "reason": "Trusted group"},
        )
        assert ok_override.status_code == 200
        assert ok_override.json()["user_override"] is True
        assert ok_override.json()["suggestion"] == "Keep"

        resync = client.get("/api/telegram/entities?account_key=1002&refresh=true")
        assert resync.status_code == 200
        group_after = next(e for e in resync.json()["entities"] if e["id"] == 702)
        assert group_after["suggestion"] == "Keep"
        assert group_after["user_override"] is True

        # Bulk leave must refuse Person 701 safely
        leave_person = client.post(
            "/api/telegram/bulk-leave",
            json={"dialog_ids": [701], "account_key": "1002"},
        )
        assert leave_person.status_code == 200
        assert leave_person.json()["succeeded"] == []
        assert len(leave_person.json()["failed"]) == 1
        assert clients_by_key["1002"].deleted_dialog_ids == []


def test_telegram_web_auth_phone_code_2fa_resend_cancel_and_expiry(
    isolated_env, monkeypatch, caplog
):
    from pathlib import Path
    import tempfile
    from telethon import errors as tg_errors

    telegram_client._AUTH_FLOWS.clear()
    telegram_client._AUTH_IP_HITS.clear()
    telegram_client._LIVE_CLIENTS.clear()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)
        monkeypatch.setattr(profile_manager, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(profile_manager, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(telegram_client, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")

        # 1. Missing API credentials returns crisp 503 error
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_ID", "")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_HASH", "")
        with TestClient(app_main.app) as client:
            missing_creds = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155550123"}
            )
            assert missing_creds.status_code == 503
            assert missing_creds.json()["error"] == "missing_credentials"

        monkeypatch.setattr(telegram_client, "TELEGRAM_API_ID", "123456")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_HASH", "fakehash")

        created_clients = []

        class FakeAuthTelethonClient:
            def __init__(self, session_base: Path, *, require_2fa=False, account_id=2002):
                self.session_base = Path(session_base)
                self.session_file = Path(f"{self.session_base}.session")
                self.require_2fa = require_2fa
                self.account_id = account_id
                self.connected = False
                self.disconnected = False
                self.hash_counter = 0
                self.logged_out = False
                created_clients.append(self)

            def is_connected(self):
                return self.connected and not self.disconnected

            async def connect(self):
                self.connected = True
                self.session_file.parent.mkdir(parents=True, exist_ok=True)
                self.session_file.write_text("partial-session-bytes", encoding="utf-8")

            async def disconnect(self):
                self.disconnected = True
                self.connected = False

            async def is_user_authorized(self):
                return True

            async def send_code_request(self, phone: str):
                self.hash_counter += 1
                return SimpleNamespace(phone_code_hash=f"hash-{self.hash_counter}")

            async def sign_in(self, phone=None, code=None, phone_code_hash=None, password=None):
                if password is not None:
                    if password != "secret-2fa":
                        raise tg_errors.PasswordHashInvalidError(request=None)
                    return SimpleNamespace(id=self.account_id)
                if code != "77889":
                    raise tg_errors.PhoneCodeInvalidError(request=None)
                if self.require_2fa:
                    raise tg_errors.SessionPasswordNeededError(request=None)
                return SimpleNamespace(id=self.account_id)

            async def get_me(self):
                return SimpleNamespace(
                    id=self.account_id,
                    first_name="Maya",
                    last_name="Lin",
                    username="mayalin",
                )

            async def log_out(self):
                self.logged_out = True

        live_sync_calls = []

        async def fake_start_live(account_key: str, trigger_sync: bool = True):
            live_sync_calls.append((account_key, trigger_sync))
            return {"account_key": account_key, "live_connected": True, "sync_started": trigger_sync}

        monkeypatch.setattr(telegram_client, "start_live_telegram_sync", fake_start_live)
        monkeypatch.setattr(
            telegram_client,
            "_create_auth_client",
            lambda base, api_id, api_hash: FakeAuthTelethonClient(base, require_2fa=True, account_id=2002),
        )

        caplog.clear()
        with TestClient(app_main.app) as client:
            # 2. Local-only enforcement rejects proxied requests
            proxied = client.post(
                "/api/telegram/auth/start",
                json={"phone": "+14155550123"},
                headers={"X-Forwarded-For": "203.0.113.9"},
            )
            assert proxied.status_code == 403

            # 3. Invalid phone number returns clear 400
            bad_phone = client.post(
                "/api/telegram/auth/start", json={"phone": "4155550123"}
            )
            assert bad_phone.status_code == 400
            assert bad_phone.json()["error"] == "invalid_phone"

            # 4. Start valid flow -> CODE_SENT with masked phone
            start_res = client.post(
                "/api/telegram/auth/start", json={"phone": "+1 415 555 0123"}
            )
            assert start_res.status_code == 200
            start_body = start_res.json()
            flow_id = start_body["flow_id"]
            assert start_body["step"] == "code"
            assert start_body["masked_phone"] == "+1********23"
            assert "415555" not in str(start_body)

            # 5. Immediate resend respects cooldown (429 with retry_after)
            early_resend = client.post(
                "/api/telegram/auth/resend", json={"flow_id": flow_id}
            )
            assert early_resend.status_code == 429
            assert early_resend.json()["retry_after"] >= 1

            # Resend succeeds after cooldown elapses on same client/flow
            telegram_client._AUTH_FLOWS[flow_id]["last_sent_at"] -= 35
            ok_resend = client.post(
                "/api/telegram/auth/resend", json={"flow_id": flow_id}
            )
            assert ok_resend.status_code == 200
            assert created_clients[0].hash_counter == 2

            # 6. Verify code triggers 2FA password step
            code_res = client.post(
                "/api/telegram/auth/verify-code",
                json={"flow_id": flow_id, "code": "77889"},
            )
            assert code_res.status_code == 200
            assert code_res.json()["step"] == "password"

            # 7. Wrong 2FA password returns 400 without destroying flow
            bad_pwd = client.post(
                "/api/telegram/auth/verify-password",
                json={"flow_id": flow_id, "password": "wrong-password"},
            )
            assert bad_pwd.status_code == 400
            assert bad_pwd.json()["error"] == "invalid_password"

            # 8. Correct 2FA password completes login, activates profile & starts live sync
            ok_pwd = client.post(
                "/api/telegram/auth/verify-password",
                json={"flow_id": flow_id, "password": "secret-2fa"},
            )
            assert ok_pwd.status_code == 200
            ok_body = ok_pwd.json()
            assert ok_body["status"] == "CONNECTED"
            assert ok_body["account_key"] == "2002"
            assert ok_body["sync_started"] is True
            assert live_sync_calls == [("2002", True)]
            assert profile_manager.get_telegram_session_path("2002").exists()

            # Verify no raw phone, code, or password appears in logs or audit_logs
            joined_logs = " ".join(r.getMessage() for r in caplog.records)
            assert "4155550123" not in joined_logs
            assert "77889" not in joined_logs
            assert "secret-2fa" not in joined_logs
            audit_dump = str(isolated_env.tables["audit_logs"])
            assert "4155550123" not in audit_dump
            assert "77889" not in audit_dump
            assert "secret-2fa" not in audit_dump

            # 9. Cancel cleans up partial session file and disconnects client
            cancel_start = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155559999"}
            )
            cancel_fid = cancel_start.json()["flow_id"]
            cancel_temp = telegram_client._AUTH_FLOWS[cancel_fid]["temp_session_base"]
            assert Path(f"{cancel_temp}.session").exists()
            cancel_res = client.post(
                "/api/telegram/auth/cancel", json={"flow_id": cancel_fid}
            )
            assert cancel_res.status_code == 200
            assert not Path(f"{cancel_temp}.session").exists()
            assert created_clients[1].disconnected is True

            # 10. 5-minute TTL expiry disconnects client, deletes partial session & rejects verify (410)
            exp_start = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155558888"}
            )
            exp_fid = exp_start.json()["flow_id"]
            exp_temp = telegram_client._AUTH_FLOWS[exp_fid]["temp_session_base"]
            telegram_client._AUTH_FLOWS[exp_fid]["expires_at"] -= 301
            after_exp = client.post(
                "/api/telegram/auth/verify-code",
                json={"flow_id": exp_fid, "code": "77889"},
            )
            assert after_exp.status_code == 410
            assert after_exp.json()["error"] == "flow_expired"
            assert not Path(f"{exp_temp}.session").exists()
            assert created_clients[2].disconnected is True


def test_telegram_web_auth_errors_duplicate_prevention_and_logout_delete(
    isolated_env, monkeypatch
):
    from pathlib import Path
    import tempfile
    from telethon import errors as tg_errors

    telegram_client._AUTH_FLOWS.clear()
    telegram_client._AUTH_IP_HITS.clear()
    telegram_client._LIVE_CLIENTS.clear()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)
        monkeypatch.setattr(profile_manager, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(profile_manager, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(telegram_client, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_ID", "123456")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_HASH", "fakehash")

        # Seed existing working session for account 1001
        existing_session = profile_manager.get_telegram_session_path("1001")
        existing_session.write_text("VALID-WORKING-SESSION-1001", encoding="utf-8")

        scenario = {"mode": "ok", "logged_out_calls": 0}

        class FakeErrorClient:
            def __init__(self, session_base: Path):
                self.session_base = Path(session_base)
                self.session_file = Path(f"{self.session_base}.session")

            def is_connected(self):
                return True

            async def connect(self):
                self.session_file.parent.mkdir(parents=True, exist_ok=True)
                if not self.session_file.exists():
                    self.session_file.write_text("NEW-OR-TEMP-SESSION", encoding="utf-8")

            async def disconnect(self):
                pass

            async def is_user_authorized(self):
                return True

            async def send_code_request(self, phone: str):
                if scenario["mode"] == "flood":
                    err = tg_errors.FloodWaitError(request=None, capture=45)
                    err.seconds = 45
                    raise err
                return SimpleNamespace(phone_code_hash="h-1001")

            async def sign_in(self, phone=None, code=None, phone_code_hash=None, password=None):
                if scenario["mode"] == "wrong_code":
                    raise tg_errors.PhoneCodeInvalidError(request=None)
                if scenario["mode"] == "expired_code":
                    raise tg_errors.PhoneCodeExpiredError(request=None)
                return SimpleNamespace(id=1001)

            async def get_me(self):
                return SimpleNamespace(
                    id=1001, first_name="TG One Updated", last_name="", username="tg1"
                )

            async def log_out(self):
                scenario["logged_out_calls"] += 1

        async def fake_start_live(account_key: str, trigger_sync: bool = True):
            return {"account_key": account_key, "live_connected": True, "sync_started": trigger_sync}

        monkeypatch.setattr(telegram_client, "start_live_telegram_sync", fake_start_live)
        monkeypatch.setattr(
            telegram_client,
            "_create_auth_client",
            lambda base, api_id, api_hash: FakeErrorClient(base),
        )

        with TestClient(app_main.app) as client:
            # 1. FloodWait shows wait seconds
            scenario["mode"] = "flood"
            flood_res = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155550101"}
            )
            assert flood_res.status_code == 429
            assert flood_res.json()["error"] == "flood_wait"
            assert flood_res.json()["retry_after"] == 45
            assert "45 seconds" in flood_res.json()["detail"]

            # 2. Wrong code & attempt rate limit never damage existing working session for 1001
            scenario["mode"] = "wrong_code"
            s1 = client.post("/api/telegram/auth/start", json={"phone": "+14155550101"})
            fid1 = s1.json()["flow_id"]
            wrong = client.post(
                "/api/telegram/auth/verify-code", json={"flow_id": fid1, "code": "00000"}
            )
            assert wrong.status_code == 400
            assert wrong.json()["error"] == "invalid_code"
            assert existing_session.read_text(encoding="utf-8") == "VALID-WORKING-SESSION-1001"

            # Expired code returns clear message & cleans up flow
            scenario["mode"] = "expired_code"
            exp = client.post(
                "/api/telegram/auth/verify-code", json={"flow_id": fid1, "code": "11111"}
            )
            assert exp.status_code == 400
            assert exp.json()["error"] == "code_expired"
            assert fid1 not in telegram_client._AUTH_FLOWS
            assert existing_session.read_text(encoding="utf-8") == "VALID-WORKING-SESSION-1001"

            # 3. Successful re-sign-in for 1001 updates existing profile instead of duplicating
            scenario["mode"] = "ok"
            s2 = client.post(
                "/api/telegram/auth/start",
                json={"phone": "+14155550101", "reconnect_account_key": "1001"},
            )
            fid2 = s2.json()["flow_id"]
            v2 = client.post(
                "/api/telegram/auth/verify-code", json={"flow_id": fid2, "code": "99999"}
            )
            assert v2.status_code == 200
            tg_rows = [
                p
                for p in isolated_env.tables["luna_profiles"]
                if p["platform"] == "telegram" and p["account_key"] == "1001"
            ]
            assert len(tg_rows) == 1
            assert tg_rows[0]["display_name"] == "TG One Updated"
            assert tg_rows[0]["is_active"] is True

            # 4. Removal attempts log_out() and deletes local .session file
            del_res = client.delete("/api/profiles/telegram/1001")
            assert del_res.status_code == 200
            assert scenario["logged_out_calls"] == 1
            assert not existing_session.exists()


def test_telegram_delivery_types_resend_next_type_and_unoccupied_account(
    isolated_env, monkeypatch
):
    from pathlib import Path
    import tempfile
    from telethon import errors as tg_errors
    from telethon.tl import types as tl_types

    telegram_client._AUTH_FLOWS.clear()
    telegram_client._COMPLETED_QR_RESULTS.clear()
    telegram_client._AUTH_IP_HITS.clear()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)
        monkeypatch.setattr(profile_manager, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(profile_manager, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(telegram_client, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_ID", "123456")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_HASH", "fakehash")

        # Seed an orphaned _pending_auth_ file to verify startup cleanup_stale_pending_sessions
        tg_dir = tmp_root / "profiles" / "telegram"
        tg_dir.mkdir(parents=True, exist_ok=True)
        orphan = tg_dir / "_pending_auth_crashed_reload.session"
        orphan.write_text("stale", encoding="utf-8")

        sent_cases = [
            (
                tl_types.auth.SentCodeTypeApp(length=5),
                tl_types.auth.CodeTypeSms(),
                "app",
                "sms",
                "SMS",
            ),
            (
                tl_types.auth.SentCodeTypeSms(length=5),
                tl_types.auth.CodeTypeCall(),
                "sms",
                "call",
                "call",
            ),
            (
                tl_types.auth.SentCodeTypeCall(length=5),
                None,
                "call",
                None,
                "another code",
            ),
            (
                tl_types.auth.SentCodeTypeMissedCall(prefix="+1800", length=4),
                tl_types.auth.CodeTypeSms(),
                "missed_call",
                "sms",
                "SMS",
            ),
            (
                tl_types.auth.SentCodeTypeFlashCall(pattern="*"),
                None,
                "flash_call",
                None,
                "another code",
            ),
            (
                tl_types.auth.SentCodeTypeEmailCode(
                    email_pattern="a***@gmail.com", length=6
                ),
                None,
                "email",
                None,
                "another code",
            ),
        ]

        blocked_cases = [
            (
                tl_types.auth.SentCodeTypeSetUpEmailRequired(),
                "email_setup_required",
            ),
            (
                tl_types.auth.SentCodeTypeFragmentSms(url="https://fragment.com", length=5),
                "unsupported_delivery",
            ),
            (
                tl_types.auth.SentCodeTypeFirebaseSms(length=6),
                "unsupported_delivery",
            ),
        ]

        state = {"next_sent": None, "unoccupied": False, "resend_calls": 0, "closed_sqlite": 0}

        class FakeSession:
            def close(self):
                state["closed_sqlite"] += 1

        class FakeDeliveryClient:
            def __init__(self, session_base: Path):
                self.session_base = Path(session_base)
                self.session_file = Path(f"{self.session_base}.session")
                self.session = FakeSession()

            def is_connected(self):
                return True

            async def connect(self):
                self.session_file.parent.mkdir(parents=True, exist_ok=True)
                self.session_file.write_text("temp", encoding="utf-8")

            async def disconnect(self):
                pass

            async def send_code_request(self, phone: str):
                if state["unoccupied"]:
                    raise tg_errors.PhoneNumberUnoccupiedError(request=None)
                s_type, n_type = state["next_sent"]
                return SimpleNamespace(
                    phone_code_hash="hash-deliv-1", type=s_type, next_type=n_type
                )

            async def __call__(self, req):
                if type(req).__name__ == "ResendCodeRequest":
                    state["resend_calls"] += 1
                    return SimpleNamespace(
                        phone_code_hash="hash-deliv-2",
                        type=tl_types.auth.SentCodeTypeSms(length=5),
                        next_type=tl_types.auth.CodeTypeCall(),
                    )
                return None

        monkeypatch.setattr(
            telegram_client,
            "_create_auth_client",
            lambda base, api_id, api_hash: FakeDeliveryClient(base),
        )

        with TestClient(app_main.app) as client:
            # Startup cleaned orphaned _pending_auth_ file
            assert not orphan.exists()

            for s_type, n_type, exp_deliv, exp_next, resend_word in sent_cases:
                telegram_client._AUTH_IP_HITS.clear()
                state["next_sent"] = (s_type, n_type)
                res = client.post(
                    "/api/telegram/auth/start", json={"phone": "+14155550111"}
                )
                assert res.status_code == 200
                body = res.json()
                assert body["delivery_type"] == exp_deliv
                assert body["next_type"] == exp_next
                assert resend_word in body["resend_message"]
                client.post(
                    "/api/telegram/auth/cancel", json={"flow_id": body["flow_id"]}
                )

            # Resend advances via ResendCodeRequest -> updates delivery_type to sms
            telegram_client._AUTH_IP_HITS.clear()
            state["next_sent"] = (
                tl_types.auth.SentCodeTypeApp(length=5),
                tl_types.auth.CodeTypeSms(),
            )
            r_start = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155550112"}
            ).json()
            fid = r_start["flow_id"]
            telegram_client._AUTH_FLOWS[fid]["last_sent_at"] -= 35
            r_resend = client.post(
                "/api/telegram/auth/resend", json={"flow_id": fid}
            )
            assert r_resend.status_code == 200
            assert state["resend_calls"] == 1
            assert r_resend.json()["delivery_type"] == "sms"
            assert r_resend.json()["next_type"] == "call"
            client.post("/api/telegram/auth/cancel", json={"flow_id": fid})
            assert state["closed_sqlite"] >= 1

            # Blocked/unsupported types return clear 400 and clean temp files
            for bad_type, err_code in blocked_cases:
                telegram_client._AUTH_IP_HITS.clear()
                state["next_sent"] = (bad_type, None)
                bad = client.post(
                    "/api/telegram/auth/start", json={"phone": "+14155550113"}
                )
                assert bad.status_code == 400
                assert bad.json()["error"] == err_code
                assert "QR" in bad.json()["detail"]

            # Non-existent Telegram number returns account_not_found
            state["unoccupied"] = True
            unocc = client.post(
                "/api/telegram/auth/start", json={"phone": "+14155550114"}
            )
            assert unocc.status_code == 400
            assert unocc.json()["error"] == "account_not_found"
            assert "cannot create" in unocc.json()["detail"]


def test_telegram_qr_login_expiry_refresh_2fa_and_success(
    isolated_env, monkeypatch
):
    import asyncio
    from datetime import datetime, timedelta, timezone
    from pathlib import Path
    import tempfile
    from telethon import errors as tg_errors

    telegram_client._AUTH_FLOWS.clear()
    telegram_client._COMPLETED_QR_RESULTS.clear()
    telegram_client._AUTH_IP_HITS.clear()

    with tempfile.TemporaryDirectory() as tmpdir:
        tmp_root = Path(tmpdir)
        monkeypatch.setattr(profile_manager, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(profile_manager, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "BACKEND_DIR", tmp_root)
        monkeypatch.setattr(telegram_client, "TELEGRAM_PROFILES_DIR", tmp_root / "profiles" / "telegram")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_ID", "123456")
        monkeypatch.setattr(telegram_client, "TELEGRAM_API_HASH", "fakehash")
        monkeypatch.setattr(
            telegram_client,
            "_render_qr_svg_data_uri",
            lambda url: f"data:image/svg+xml;base64,FAKE_{len(url)}",
        )

        qr_state = {"mode": "expire_then_ok", "recreates": 0}

        class FakeQRLogin:
            def __init__(self, client):
                self._client = client
                self.url = "tg://login?token=initial"
                self.expires = datetime.now(timezone.utc) + timedelta(seconds=30)

            async def recreate(self):
                qr_state["recreates"] += 1
                self.url = f"tg://login?token=refresh-{qr_state['recreates']}"
                self.expires = datetime.now(timezone.utc) + timedelta(seconds=30)

            async def wait(self, timeout=None):
                await asyncio.sleep(0.02)
                if qr_state["mode"] == "expire_then_ok" and qr_state["recreates"] == 0:
                    raise asyncio.TimeoutError()
                if qr_state["mode"] == "2fa":
                    raise tg_errors.SessionPasswordNeededError(request=None)
                return SimpleNamespace(id=3003)

        class FakeQRClient:
            def __init__(self, session_base: Path):
                self.session_base = Path(session_base)
                self.session_file = Path(f"{self.session_base}.session")

            def is_connected(self):
                return True

            async def connect(self):
                self.session_file.parent.mkdir(parents=True, exist_ok=True)
                self.session_file.write_text("qr-temp-session", encoding="utf-8")

            async def disconnect(self):
                pass

            async def qr_login(self):
                return FakeQRLogin(self)

            async def sign_in(self, password=None):
                if password != "qr-2fa-pass":
                    raise tg_errors.PasswordHashInvalidError(request=None)
                return SimpleNamespace(id=3003)

            async def get_me(self):
                return SimpleNamespace(
                    id=3003, first_name="QR", last_name="User", username="qruser"
                )

        async def fake_start_live(account_key: str, trigger_sync: bool = True):
            return {"account_key": account_key, "live_connected": True, "sync_started": trigger_sync}

        monkeypatch.setattr(telegram_client, "start_live_telegram_sync", fake_start_live)
        monkeypatch.setattr(
            telegram_client,
            "_create_auth_client",
            lambda base, api_id, api_hash: FakeQRClient(base),
        )

        import time
        with TestClient(app_main.app) as client:
            # Local-only guard on QR start
            proxied = client.post(
                "/api/telegram/auth/qr/start",
                headers={"X-Forwarded-For": "198.51.100.2"},
            )
            assert proxied.status_code == 403

            # Case A: QR expires -> EXPIRED -> refresh -> scan succeeds -> CONNECTED
            qr_state["mode"] = "expire_then_ok"
            start_qr = client.post("/api/telegram/auth/qr/start")
            assert start_qr.status_code == 200
            fid = start_qr.json()["flow_id"]
            assert start_qr.json()["qr_svg"].startswith("data:image/svg+xml;base64,")

            time.sleep(0.08)
            st1 = client.get(f"/api/telegram/auth/qr/status/{fid}")
            assert st1.status_code == 200
            assert st1.json()["status"] == "EXPIRED"

            ref = client.post("/api/telegram/auth/qr/refresh", json={"flow_id": fid})
            assert ref.status_code == 200
            assert qr_state["recreates"] == 1

            time.sleep(0.08)
            st2 = client.get(f"/api/telegram/auth/qr/status/{fid}")
            assert st2.status_code == 200
            assert st2.json()["status"] == "CONNECTED"
            assert st2.json()["account_key"] == "3003"
            assert profile_manager.get_telegram_session_path("3003").exists()

            # Case B: QR scan requires 2FA password -> verify-password finishes cleanly
            qr_state["mode"] = "2fa"
            start_2fa = client.post("/api/telegram/auth/qr/start")
            assert start_2fa.status_code == 200
            fid2 = start_2fa.json()["flow_id"]
            time.sleep(0.08)
            st_2fa = client.get(f"/api/telegram/auth/qr/status/{fid2}")
            assert st_2fa.status_code == 200
            assert st_2fa.json()["step"] == "password"

            fin_2fa = client.post(
                "/api/telegram/auth/verify-password",
                json={"flow_id": fid2, "password": "qr-2fa-pass"},
            )
            assert fin_2fa.status_code == 200
            assert fin_2fa.json()["status"] == "CONNECTED"
            assert fin_2fa.json()["account_key"] == "3003"
