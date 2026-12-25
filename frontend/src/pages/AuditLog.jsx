import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Play, Radio } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

const PAGE_SIZE = 50;

export function AuditLogPanel({ embedded = false }) {
  const { activePlatform, activeAccountKey } = useProfiles();
  const { enqueueTelegramCall } = useLunaData();

  const [logs, setLogs] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [realtimeActive, setRealtimeActive] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setPage(0);
  }, [activePlatform, activeAccountKey]);

  const fetchLogs = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }
    if (!activeAccountKey) {
      setLogs([]);
      setTotalCount(0);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    const { data, error: queryError, count } = await supabase
      .from("audit_logs")
      .select("*", { count: "exact" })
      .eq("platform", activePlatform)
      .eq("account_key", activeAccountKey)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (queryError) {
      setError(queryError.message);
    } else {
      setLogs(data || []);
      setTotalCount(count ?? 0);
      setLastRefreshedAt(Date.now());
    }
    setLoading(false);
  }, [activePlatform, activeAccountKey, page]);

  useEffect(() => {
    fetchLogs();
    if (!supabase || !activeAccountKey || page !== 0) {
      setRealtimeActive(false);
      return undefined;
    }

    const channel = supabase
      .channel(`luna-audit-${activePlatform}-${activeAccountKey}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "audit_logs" },
        (payload) => {
          const entry = payload?.new;
          if (!entry) return;
          if (
            entry.platform !== activePlatform ||
            entry.account_key !== activeAccountKey
          ) {
            return;
          }
          setLogs((prev) => [entry, ...prev.slice(0, PAGE_SIZE - 1)]);
          setTotalCount((c) => c + 1);
        }
      )
      .subscribe((status) => {
        setRealtimeActive(status === "SUBSCRIBED");
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchLogs, activePlatform, activeAccountKey, page]);

  const handleRunScan = async () => {
    if (!activeAccountKey) return;
    setScanning(true);
    setError("");
    try {
      if (activePlatform === "gmail") {
        await apiRequest(
          `/api/triage/gmail?limit=10&account_key=${encodeURIComponent(activeAccountKey)}`,
          { method: "POST" }
        );
      } else {
        await enqueueTelegramCall(() =>
          apiRequest(
            `/api/triage/telegram?limit=15&account_key=${encodeURIComponent(activeAccountKey)}`,
            { method: "POST" }
          )
        );
      }
      await fetchLogs();
    } catch (err) {
      setError(err.message || "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="space-y-4">
      {!embedded ? (
        <PageHeader
          title="Audit Log"
          lastRefreshedAt={lastRefreshedAt}
          secondaryAction={{
            label: "Reload",
            onClick: fetchLogs,
            disabled: loading || !activeAccountKey,
            spinning: loading,
          }}
          primaryAction={{
            label: scanning
              ? "Scanning..."
              : activePlatform === "gmail"
                ? "Scan Inbox"
                : "Triage Telegram",
            icon: <Play className="h-3.5 w-3.5" />,
            onClick: handleRunScan,
            disabled: scanning || !activeAccountKey,
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="luna-badge luna-badge-primary">
              <Radio className="h-3 w-3" />
              <span>{realtimeActive ? "LIVE REALTIME" : "SYNCED"}</span>
            </span>
            <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
              {totalCount} events
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchLogs}
              disabled={loading || !activeAccountKey}
              className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-surface disabled:opacity-50"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={handleRunScan}
              disabled={scanning || !activeAccountKey}
              className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>
                {scanning
                  ? "Scanning..."
                  : activePlatform === "gmail"
                    ? "Triage Gmail"
                    : "Triage Telegram"}
              </span>
            </button>
          </div>
        </div>
      )}

      {!embedded && (
        <div className="flex items-center justify-between gap-2">
          <span className="luna-badge luna-badge-primary">
            <Radio className="h-3 w-3" />
            <span>{realtimeActive ? "LIVE REALTIME" : "SYNCED"}</span>
          </span>
          <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
            {totalCount} events
          </span>
        </div>
      )}

      {error && (
        <div
          className="luna-card neu-card flex items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={fetchLogs}
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      <div className="luna-card neu-card overflow-hidden p-2 sm:p-3">
        {loading && logs.length === 0 ? (
          <div className="space-y-2 p-1">
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
          </div>
        ) : logs.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No {activePlatform} audit events for this profile.
            </span>
            {activeAccountKey && (
              <button
                type="button"
                onClick={handleRunScan}
                disabled={scanning}
                className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{scanning ? "Scanning..." : "Run triage"}</span>
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="luna-row flex flex-col gap-2 p-3 sm:flex-row sm:items-start sm:justify-between"
                style={{ backgroundColor: "var(--surface-secondary)" }}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="luna-badge luna-badge-secondary">
                      {entry.action_type || entry.action}
                    </span>
                    {entry.was_overridden && (
                      <span className="luna-badge luna-badge-primary">
                        USER OVERRIDE
                      </span>
                    )}
                  </div>
                  <p className="break-words text-sm font-semibold">
                    {entry.target_summary}
                  </p>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {entry.reasoning}
                  </p>
                </div>

                <div
                  className="font-mono-code shrink-0 text-left text-[11px] sm:text-right"
                  style={{ color: "var(--text-muted)" }}
                >
                  <div>{formatShortDate(entry.created_at)}</div>
                  {entry.confidence != null && (
                    <div className="mt-0.5">
                      conf: {Math.round(Number(entry.confidence) * 100)}%
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {totalCount > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <button
            type="button"
            disabled={page === 0 || loading}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Prev</span>
          </button>
          <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
            Page {page + 1} of {totalPages}
          </span>
          <button
            type="button"
            disabled={page + 1 >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
}

export default function AuditLog() {
  return <AuditLogPanel />;
}

