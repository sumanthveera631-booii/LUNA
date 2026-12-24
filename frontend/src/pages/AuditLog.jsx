import { useCallback, useEffect, useState } from "react";
import { Radio, RefreshCw } from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

export default function AuditLog() {
  const { activeAccountKeys } = useProfiles();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [realtimeActive, setRealtimeActive] = useState(false);
  const [error, setError] = useState("");

  const fetchLogs = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    let query = supabase
      .from("audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100);

    if (activeAccountKeys.length > 0) {
      const orFilters = [
        ...activeAccountKeys.map((k) => `account_key.eq.${k}`),
        "account_key.is.null",
      ];
      query = query.or(orFilters.join(","));
    }

    const { data, error: queryError } = await query;

    if (queryError) setError(queryError.message);
    else setLogs(data || []);
    setLoading(false);
  }, [activeAccountKeys]);

  useEffect(() => {
    fetchLogs();
    if (!supabase) return undefined;

    const channel = supabase
      .channel("luna-audit-logs")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "audit_logs" },
        (payload) => {
          const entry = payload?.new;
          if (!entry) return;
          if (
            activeAccountKeys.length > 0 &&
            entry.account_key &&
            !activeAccountKeys.includes(entry.account_key)
          ) {
            return;
          }
          setLogs((prev) => [entry, ...prev.slice(0, 99)]);
        }
      )
      .subscribe((status) => {
        setRealtimeActive(status === "SUBSCRIBED");
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchLogs, activeAccountKeys]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
          Audit Log
        </h2>

        <div className="flex items-center gap-2.5">
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
            <Radio className="h-3 w-3" />
            <span>{realtimeActive ? "LIVE REALTIME" : "CONNECTING"}</span>
          </span>

          <button
            type="button"
            onClick={fetchLogs}
            disabled={loading}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface)",
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Reload</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          className="neu-card rounded-xl px-4 py-3 text-xs"
          style={{
            backgroundColor: "var(--surface-tertiary)",
          }}
        >
          {error}
        </div>
      )}

      <div className="luna-card neu-card overflow-hidden rounded-xl">
        {loading && logs.length === 0 ? (
          <div className="p-8 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            Loading...
          </div>
        ) : logs.length === 0 ? (
          <div className="p-8 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            No audit events.
          </div>
        ) : (
          <div className="space-y-2 p-3">
            {logs.map((entry) => (
              <div
                key={entry.id}
                className="neu-inset flex flex-col gap-2 rounded-xl p-4 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="luna-badge luna-badge-secondary neu-chip font-mono-code">
                      {entry.action_type || entry.action}
                    </span>
                    <span className="luna-badge luna-badge-muted neu-chip font-mono-code uppercase">
                      {entry.platform}
                    </span>
                    {entry.was_overridden && (
                      <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
                        USER OVERRIDE
                      </span>
                    )}
                  </div>
                  <p className="text-highlight inline-block text-sm font-medium">{entry.target_summary}</p>
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {entry.reasoning}
                  </p>
                </div>

                <div className="font-mono-code shrink-0 text-right text-xs" style={{ color: "var(--text-muted)" }}>
                  <div>{formatShortDate(entry.created_at)}</div>
                  {entry.confidence != null && (
                    <div className="mt-1">
                      conf: {Math.round(Number(entry.confidence) * 100)}%
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
