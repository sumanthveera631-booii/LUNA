import { useCallback, useEffect, useState } from "react";
import { Play, Radio, RefreshCw } from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

export default function AuditLog() {
  const { activePlatform, activeAccountKey } = useProfiles();
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [realtimeActive, setRealtimeActive] = useState(false);
  const [error, setError] = useState("");

  const fetchLogs = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }

    if (!activeAccountKey) {
      setLogs([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    const { data, error: queryError } = await supabase
      .from("audit_logs")
      .select("*")
      .eq("platform", activePlatform)
      .eq("account_key", activeAccountKey)
      .order("created_at", { ascending: false })
      .limit(100);

    if (queryError) setError(queryError.message);
    else setLogs(data || []);
    setLoading(false);
  }, [activePlatform, activeAccountKey]);

  useEffect(() => {
    fetchLogs();
    if (!supabase || !activeAccountKey) return undefined;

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
          setLogs((prev) => [entry, ...prev.slice(0, 99)]);
        }
      )
      .subscribe((status) => {
        setRealtimeActive(status === "SUBSCRIBED");
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchLogs, activePlatform, activeAccountKey]);

  const handleRunScan = async () => {
    setScanning(true);
    setError("");
    try {
      const endpoint =
        activePlatform === "gmail"
          ? "/api/triage/gmail?limit=10"
          : "/api/triage/telegram?limit=15";
      await apiRequest(endpoint, { method: "POST" });
      await fetchLogs();
    } catch (err) {
      setError(err.message || "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            Audit Log
          </h2>
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code uppercase">
            {activePlatform}
          </span>
        </div>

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
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No {activePlatform} audit events for this profile.
            </span>
            <button
              type="button"
              onClick={handleRunScan}
              disabled={scanning}
              className="luna-focus neu-button inline-flex items-center gap-2 px-4 py-2 text-xs font-medium disabled:opacity-50"
              style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
            >
              <Play className="h-3.5 w-3.5" />
              <span>{scanning ? "Scanning..." : "Run Scan"}</span>
            </button>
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
                  <p className="text-highlight inline-block text-sm font-medium">
                    {entry.target_summary}
                  </p>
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
