from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
import sys

from fastapi.testclient import TestClient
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
