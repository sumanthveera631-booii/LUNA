import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

function computeDaysElapsed(row) {
  const raw = row.created_at || row.received_at;
  if (!raw) return 0;
  const ms = Date.now() - new Date(raw).getTime();
  return Math.max(0, Math.floor(ms / (1000 * 60 * 60 * 24)));
}

export default function CleanupApprovals() {
  const { activePlatform, activeAccountKey } = useProfiles();
  const [commercialRows, setCommercialRows] = useState([]);
  const [approvalRows, setApprovalRows] = useState([]);
  const [retentionDays, setRetentionDays] = useState(90);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");

  const loadQueues = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }

    if (!activeAccountKey) {
      setCommercialRows([]);
      setApprovalRows([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");

    const settingsPromise = supabase
      .from("luna_settings")
      .select("*")
      .eq("id", 1)
      .limit(1);

    if (activePlatform === "gmail") {
      const [msgRes, setRes] = await Promise.all([
        supabase
          .from("messages")
          .select("*")
          .eq("platform", "gmail")
          .eq("account_key", activeAccountKey)
          .eq("category", "COMMERCIAL")
          .order("created_at", { ascending: true })
          .limit(150),
        settingsPromise,
      ]);

      if (msgRes.error) setError(msgRes.error.message);
      else setCommercialRows(msgRes.data || []);
      setApprovalRows([]);

      if (setRes.data?.[0]?.commercial_retention_days) {
        setRetentionDays(Number(setRes.data[0].commercial_retention_days));
      }
    } else {
      const appRes = await supabase
        .from("approval_queue")
        .select("*")
        .eq("platform", "telegram")
        .eq("account_key", activeAccountKey)
        .eq("status", "PENDING")
        .order("created_at", { ascending: false });

      if (appRes.error) setError(appRes.error.message);
      else setApprovalRows(appRes.data || []);
      setCommercialRows([]);
    }

    setSelectedIds([]);
    setLoading(false);
  }, [activePlatform, activeAccountKey]);

  useEffect(() => {
    loadQueues();
  }, [loadQueues]);

  const handleRunScan = async () => {
    setScanning(true);
    setError("");
    try {
      const endpoint =
        activePlatform === "gmail"
          ? "/api/triage/gmail?limit=10"
          : "/api/triage/telegram?limit=15";
      await apiRequest(endpoint, { method: "POST" });
      await loadQueues();
    } catch (err) {
      setError(err.message || "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const handleDecision = async (messageId, action) => {
    setBusyKey(`${messageId}:${action}`);
    setError("");
    try {
      await apiRequest("/api/cleanup/decision", {
        method: "POST",
        body: JSON.stringify({ message_id: messageId, action }),
      });
      await loadQueues();
    } catch (err) {
      setError(err.message || "Cleanup decision failed.");
    } finally {
      setBusyKey("");
    }
  };

  const handleBulkDecision = async (action) => {
    if (selectedIds.length === 0) return;
    setBusyKey(`bulk:${action}`);
    setError("");
    try {
      for (const id of selectedIds) {
        await apiRequest("/api/cleanup/decision", {
          method: "POST",
          body: JSON.stringify({ message_id: id, action }),
        });
      }
      await loadQueues();
    } catch (err) {
      setError(err.message || "Bulk cleanup action failed.");
    } finally {
      setBusyKey("");
    }
  };

  const handleRestore = async (messageId) => {
    setBusyKey(`${messageId}:RESTORE`);
    setError("");
    try {
      await apiRequest("/api/cleanup/restore", {
        method: "POST",
        body: JSON.stringify({ message_id: messageId }),
      });
      await loadQueues();
    } catch (err) {
      setError(err.message || "Restore failed.");
    } finally {
      setBusyKey("");
    }
  };

  const handleTelegramApproval = async (approvalId, action) => {
    setBusyKey(`tg:${approvalId}:${action}`);
    setError("");
    try {
      await apiRequest("/api/approvals/decide", {
        method: "POST",
        body: JSON.stringify({ approval_id: approvalId, action }),
      });
      await loadQueues();
    } catch (err) {
      setError(err.message || "Approval action failed.");
    } finally {
      setBusyKey("");
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const pendingCommercial = commercialRows.filter(
    (r) => r.deletion_status === "PENDING_REVIEW"
  );

  const isGmail = activePlatform === "gmail";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            {isGmail ? "Cleanup" : "Approvals"}
          </h2>
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code uppercase">
            {activePlatform}
          </span>
        </div>

        <button
          type="button"
          onClick={loadQueues}
          disabled={loading}
          className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
          style={{
            backgroundColor: "var(--surface)",
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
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

      {isGmail ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-highlight inline-block text-base font-semibold">
                Commercial Queue ({retentionDays}d)
              </h3>
              <span className="luna-badge luna-badge-muted neu-chip font-mono-code">
                Trash at Day {retentionDays} · 30d Gmail recovery
              </span>
            </div>

            {pendingCommercial.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      selectedIds.length === pendingCommercial.length
                        ? []
                        : pendingCommercial.map((r) => r.id)
                    )
                  }
                  className="luna-focus neu-button rounded-lg px-2.5 py-1.5 text-xs"
                  style={{
                    color: "var(--text-secondary)",
                  }}
                >
                  {selectedIds.length === pendingCommercial.length
                    ? "Clear Selection"
                    : `Select Pending (${pendingCommercial.length})`}
                </button>

                {selectedIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleBulkDecision("APPROVE")}
                      className="luna-focus neu-button rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                      style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
                    >
                      Approve Trash ({selectedIds.length})
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleBulkDecision("KEEP")}
                      className="luna-focus neu-button rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                      style={{
                        color: "var(--text-primary)",
                      }}
                    >
                      Keep Selected
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            {loading && commercialRows.length === 0 ? (
              <div className="luna-card neu-card rounded-xl p-6 text-sm" style={{ color: "var(--text-secondary)" }}>
                Loading...
              </div>
            ) : commercialRows.length === 0 ? (
              <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-4 rounded-xl p-6">
                <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  No commercial items for this Gmail profile.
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
              commercialRows.map((row) => {
                const daysElapsed = computeDaysElapsed(row);
                const pct = Math.min(100, Math.round((daysElapsed / retentionDays) * 100));
                const isTrashed = row.deletion_status === "TRASHED";
                const isPending = row.deletion_status === "PENDING_REVIEW";

                return (
                  <div key={row.id} className="luna-card neu-card rounded-xl p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        {isPending && (
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(row.id)}
                            onChange={() => toggleSelect(row.id)}
                            aria-label={`Select ${row.title || row.sender_name}`}
                            className="mt-1 h-4 w-4"
                            style={{ accentColor: "var(--accent)" }}
                          />
                        )}
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="luna-badge luna-badge-secondary neu-chip">
                              {row.subcategory || "COMMERCIAL"}
                            </span>
                            <span className="luna-badge luna-badge-muted neu-chip font-mono-code">
                              {row.deletion_status || "NONE"}
                            </span>
                          </div>
                          <h4 className="text-highlight mt-2 inline-block text-sm font-semibold">
                            {row.title || "(No subject)"}
                          </h4>
                          <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                            {row.sender_name} · {row.ai_summary}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isTrashed ? (
                          <button
                            type="button"
                            disabled={Boolean(busyKey)}
                            onClick={() => handleRestore(row.id)}
                            className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            style={{
                              color: "var(--accent)",
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Restore from Trash</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={Boolean(busyKey)}
                              onClick={() => handleDecision(row.id, "APPROVE")}
                              className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                              style={{
                                backgroundColor: "var(--primary)",
                                color: "#FFFFFF",
                              }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Approve Trash</span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyKey)}
                              onClick={() => handleDecision(row.id, "REJECT")}
                              className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Reject</span>
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyKey)}
                              onClick={() => handleDecision(row.id, "KEEP")}
                              className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              <span>Keep Permanently</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Day X / 90 Progress */}
                    <div className="mt-4">
                      <div
                        className="font-mono-code mb-1.5 flex items-center justify-between text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <span>
                          Day {daysElapsed} / {retentionDays}
                        </span>
                        <span>
                          Scheduled: {formatShortDate(row.deletion_scheduled_at)}
                        </span>
                      </div>
                      <div
                        className="neu-progress h-1.5 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: "var(--surface-tertiary)" }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-highlight inline-block text-base font-semibold">
              Telegram Approvals
            </h3>
            <span className="luna-badge luna-badge-muted neu-chip font-mono-code">
              Explicit approval required
            </span>
          </div>

          <div className="space-y-2.5">
            {loading && approvalRows.length === 0 ? (
              <div className="luna-card neu-card rounded-xl p-6 text-sm" style={{ color: "var(--text-secondary)" }}>
                Loading...
              </div>
            ) : approvalRows.length === 0 ? (
              <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-4 rounded-xl p-6">
                <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  No pending approvals for this Telegram profile.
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
              approvalRows.map((item) => (
                <div
                  key={item.id}
                  className="luna-card neu-card flex flex-wrap items-center justify-between gap-4 rounded-xl p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="luna-badge luna-badge-primary neu-chip">
                        {item.proposed_action}
                      </span>
                      <span className="font-mono-code text-xs" style={{ color: "var(--text-muted)" }}>
                        ID: {item.target_id}
                      </span>
                    </div>
                    <h4 className="text-highlight inline-block text-sm font-semibold">
                      {item.target_name}
                    </h4>
                    <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      {item.ai_reasoning}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleTelegramApproval(item.id, "APPROVE")}
                      className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
                      style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Approve Exit</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busyKey)}
                      onClick={() => handleTelegramApproval(item.id, "REJECT")}
                      className="luna-focus neu-button inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}
    </div>
  );
}
