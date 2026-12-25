import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  LogOut,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { ConfirmDialog } from "../components/ui/ConfirmDialog.jsx";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

const PAGE_SIZE = 50;

function computeDaysElapsed(row) {
  const raw = row.created_at || row.received_at;
  if (!raw) return 0;
  const ms = Date.now() - new Date(raw).getTime();
  return Math.max(0, Math.floor(ms / (1000 * 60 * 60 * 24)));
}

function getApprovalMeta(proposedAction) {
  if (proposedAction === "EXIT_GROUP") {
    return {
      buttonLabel: "Leave Group",
      note: "Leaves this group or channel in Telegram",
      isDestructive: true,
    };
  }
  if (proposedAction === "ARCHIVE_CHAT") {
    return {
      buttonLabel: "Mark Reviewed",
      note: "Marks reviewed in LUNA only — Telegram chats are not archived",
      isDestructive: false,
    };
  }
  return {
    buttonLabel: "Mark Reviewed",
    note: "Marks reviewed in LUNA only — no Telegram action taken",
    isDestructive: false,
  };
}

export default function CleanupApprovals() {
  const { activePlatform, activeAccountKey } = useProfiles();
  const {
    enqueueTelegramCall,
    scheduleUndoAction,
    runGmailBulkWithLimit,
    refreshStats,
    adjustApprovalCountLocal,
    setBulkBarVisible,
    pushNotice,
  } = useLunaData();

  const [commercialRows, setCommercialRows] = useState([]);
  const [approvalRows, setApprovalRows] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [retentionDays, setRetentionDays] = useState(90);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [confirmExitItem, setConfirmExitItem] = useState(null);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [error, setError] = useState("");

  const isGmail = activePlatform === "gmail";

  useEffect(() => {
    setPage(0);
    setSelectedIds([]);
    setSelectMode(false);
  }, [activePlatform, activeAccountKey]);

  useEffect(() => {
    setBulkBarVisible(isGmail && selectMode && selectedIds.length > 0);
    return () => setBulkBarVisible(false);
  }, [isGmail, selectMode, selectedIds.length, setBulkBarVisible]);

  const loadQueues = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }
    if (!activeAccountKey) {
      setCommercialRows([]);
      setApprovalRows([]);
      setTotalCount(0);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    if (isGmail) {
      const [msgRes, setRes] = await Promise.all([
        supabase
          .from("messages")
          .select("*", { count: "exact" })
          .eq("platform", "gmail")
          .eq("account_key", activeAccountKey)
          .eq("category", "COMMERCIAL")
          .eq("classification_status", "CLASSIFIED")
          .not("folder", "eq", "SENT")
          .order("created_at", { ascending: true })
          .range(from, to),
        supabase.from("luna_settings").select("*").eq("id", 1).limit(1),
      ]);

      if (msgRes.error) setError(msgRes.error.message);
      else {
        setCommercialRows(msgRes.data || []);
        setTotalCount(msgRes.count ?? 0);
        setLastRefreshedAt(Date.now());
      }
      setApprovalRows([]);

      if (setRes.data?.[0]?.commercial_retention_days) {
        setRetentionDays(Number(setRes.data[0].commercial_retention_days));
      }
    } else {
      const appRes = await supabase
        .from("approval_queue")
        .select("*", { count: "exact" })
        .eq("platform", "telegram")
        .eq("account_key", activeAccountKey)
        .eq("status", "PENDING")
        .order("created_at", { ascending: false })
        .range(from, to);

      if (appRes.error) setError(appRes.error.message);
      else {
        setApprovalRows(appRes.data || []);
        setTotalCount(appRes.count ?? 0);
        setLastRefreshedAt(Date.now());
      }
      setCommercialRows([]);
    }

    setSelectedIds([]);
    setLoading(false);
  }, [activeAccountKey, isGmail, page]);

  useEffect(() => {
    loadQueues();
  }, [loadQueues]);

  const handleRunScan = async () => {
    if (!activeAccountKey) return;
    setScanning(true);
    setError("");
    try {
      if (isGmail) {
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
      await Promise.all([
        loadQueues(),
        refreshStats({
          platform: activePlatform,
          accountKey: activeAccountKey,
          silent: true,
        }),
      ]);
    } catch (err) {
      setError(err.message || "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const scheduleGmailCleanup = (rows, action) => {
    if (!rows.length || !activeAccountKey) return;
    const ids = rows.map((r) => r.id);
    const snapshot = new Map(rows.map((r) => [r.id, { ...r }]));
    const statusMap = {
      APPROVE: "TRASHED",
      REJECT: "REJECTED",
      KEEP: "REJECTED",
    };
    const nextStatus = statusMap[action];
    const targetAccount = activeAccountKey;

    const patchRows = (updates) => {
      setCommercialRows((prev) =>
        prev.map((row) => (updates.has(row.id) ? updates.get(row.id) : row))
      );
    };

    const label =
      action === "APPROVE"
        ? `Trash ${ids.length} commercial email(s)`
        : action === "KEEP"
          ? `Keep ${ids.length} email(s) permanently`
          : `Reject cleanup for ${ids.length} email(s)`;

    scheduleUndoAction({
      label,
      scopeKey: `gmail:${targetAccount}`,
      onOptimistic: () => {
        const updates = new Map();
        for (const r of rows) {
          updates.set(r.id, {
            ...r,
            deletion_status: nextStatus,
            deletion_eligible: false,
            keep_permanent: action === "KEEP",
          });
        }
        patchRows(updates);
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      },
      onRollback: (failedIds) => {
        const rollbackSet = new Set(failedIds || ids);
        const updates = new Map();
        for (const id of rollbackSet) {
          if (snapshot.has(id)) updates.set(id, snapshot.get(id));
        }
        patchRows(updates);
      },
      execute: async () => {
        const res = await runGmailBulkWithLimit(ids, action, 3);
        if (res.failed.length > 0) {
          const updates = new Map();
          for (const f of res.failed) {
            if (snapshot.has(f.id)) updates.set(f.id, snapshot.get(f.id));
          }
          patchRows(updates);
          pushNotice(
            `${res.failed.length} of ${ids.length} cleanup update(s) failed and were restored.`,
            "error"
          );
        } else {
          pushNotice(`Updated ${res.succeeded.length} commercial email(s).`, "info");
        }
        await refreshStats({
          platform: "gmail",
          accountKey: targetAccount,
          silent: true,
        });
      },
    });
  };

  const handleRestore = async (messageId) => {
    setBusyKey(`${messageId}:RESTORE`);
    setError("");
    try {
      await apiRequest("/api/cleanup/restore", {
        method: "POST",
        body: JSON.stringify({ message_id: messageId }),
      });
      await Promise.all([
        loadQueues(),
        refreshStats({
          platform: "gmail",
          accountKey: activeAccountKey,
          silent: true,
        }),
      ]);
      pushNotice("Restored email from Gmail Trash.", "info");
    } catch (err) {
      setError(err.message || "Restore failed.");
    } finally {
      setBusyKey("");
    }
  };

  const executeApprovalDirect = async (item, action) => {
    if (!activeAccountKey) return;
    const targetAccount = activeAccountKey;
    setBusyKey(`tg:${item.id}:${action}`);
    setError("");
    try {
      await enqueueTelegramCall(() =>
        apiRequest("/api/approvals/decide", {
          method: "POST",
          body: JSON.stringify({ approval_id: item.id, action }),
        })
      );
      setApprovalRows((prev) => prev.filter((r) => r.id !== item.id));
      adjustApprovalCountLocal(targetAccount, -1);
      pushNotice(
        action === "REJECT" ? "Approval dismissed." : "Marked reviewed in LUNA.",
        "info"
      );
    } catch (err) {
      setError(err.message || "Approval action failed.");
    } finally {
      setBusyKey("");
    }
  };

  const scheduleTelegramExitApproval = (item) => {
    if (!item || !activeAccountKey) return;
    const targetAccount = activeAccountKey;
    setConfirmExitItem(null);

    scheduleUndoAction({
      label: `Leave group "${item.target_name}"`,
      scopeKey: `telegram:${targetAccount}`,
      onOptimistic: () => {
        setApprovalRows((prev) => prev.filter((r) => r.id !== item.id));
        adjustApprovalCountLocal(targetAccount, -1);
      },
      onRollback: () => {
        setApprovalRows((prev) =>
          prev.some((r) => r.id === item.id) ? prev : [item, ...prev]
        );
        adjustApprovalCountLocal(targetAccount, 1);
      },
      execute: async () => {
        await enqueueTelegramCall(() =>
          apiRequest("/api/approvals/decide", {
            method: "POST",
            body: JSON.stringify({ approval_id: item.id, action: "APPROVE" }),
          })
        );
        pushNotice(`Left Telegram group "${item.target_name}".`, "info");
      },
    });
  };

  const pendingCommercial = useMemo(
    () => commercialRows.filter((r) => r.deletion_status === "PENDING_REVIEW"),
    [commercialRows]
  );

  const selectedRows = useMemo(
    () => commercialRows.filter((r) => selectedIds.includes(r.id)),
    [commercialRows, selectedIds]
  );

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="space-y-4 pb-20">
      <PageHeader
        title={isGmail ? "90-Day Cleanup" : "Approval Queue"}
        lastRefreshedAt={lastRefreshedAt}
        secondaryAction={{
          label: "Refresh",
          onClick: loadQueues,
          disabled: loading || !activeAccountKey,
          spinning: loading,
        }}
        primaryAction={
          isGmail && pendingCommercial.length > 0
            ? {
                label: selectMode ? "Done Selecting" : "Select",
                icon: <CheckSquare className="h-3.5 w-3.5" />,
                onClick: () =>
                  setSelectMode((prev) => {
                    if (prev) setSelectedIds([]);
                    return !prev;
                  }),
              }
            : {
                label: scanning
                  ? "Scanning..."
                  : isGmail
                    ? "Scan Inbox"
                    : "Triage Telegram",
                icon: <Play className="h-3.5 w-3.5" />,
                onClick: handleRunScan,
                disabled: scanning || !activeAccountKey,
              }
        }
      />

      {error && (
        <div
          className="luna-card neu-card flex items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadQueues}
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      {!activeAccountKey ? (
        <section className="luna-card neu-card space-y-3 p-5">
          {isGmail ? (
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              Connect or select a Gmail profile from the navigation drawer.
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4" style={{ color: "var(--accent)" }} />
                <h3 className="text-sm font-bold">Telegram session required</h3>
              </div>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Authenticate once from terminal before reviewing Telegram approvals:
              </p>
              <pre className="neu-inset font-mono-code overflow-x-auto p-3 text-xs">
                cd backend && python -m app.connectors.telegram_client
              </pre>
            </>
          )}
        </section>
      ) : isGmail ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="luna-badge luna-badge-muted">
                Trash at Day {retentionDays} · 30d Gmail recovery
              </span>
              <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
                {totalCount} commercial items
              </span>
            </div>

            {selectMode && pendingCommercial.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.length === pendingCommercial.length
                      ? []
                      : pendingCommercial.map((r) => r.id)
                  )
                }
                className="luna-focus neu-chip tap-target-sm-md px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: "var(--surface-secondary)",
                  color: "var(--accent)",
                }}
              >
                {selectedIds.length === pendingCommercial.length
                  ? "Clear pending"
                  : `Select pending (${pendingCommercial.length})`}
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {loading && commercialRows.length === 0 ? (
              <div className="space-y-2">
                <div className="luna-skeleton h-28" />
                <div className="luna-skeleton h-28" />
              </div>
            ) : commercialRows.length === 0 ? (
              <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-3 p-5">
                <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  No commercial items in review for this Gmail profile.
                </span>
                <button
                  type="button"
                  onClick={handleRunScan}
                  disabled={scanning}
                  className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{scanning ? "Scanning..." : "Scan Inbox"}</span>
                </button>
              </div>
            ) : (
              commercialRows.map((row) => {
                const daysElapsed = computeDaysElapsed(row);
                const pct = Math.min(
                  100,
                  Math.round((daysElapsed / retentionDays) * 100)
                );
                const isTrashed = row.deletion_status === "TRASHED";
                const isPending = row.deletion_status === "PENDING_REVIEW";
                const isSelected = selectedIds.includes(row.id);

                return (
                  <motion.div
                    key={row.id}
                    layout="position"
                    className="luna-card neu-card p-4"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="flex min-w-0 items-start gap-2.5">
                        {selectMode && isPending && (
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedIds((prev) =>
                                prev.includes(row.id)
                                  ? prev.filter((x) => x !== row.id)
                                  : [...prev, row.id]
                              )
                            }
                            aria-label={`Select ${row.title || row.sender_name}`}
                            className="luna-focus tap-target flex shrink-0 items-center justify-center rounded-lg"
                            style={{
                              color: isSelected
                                ? "var(--accent)"
                                : "var(--text-muted)",
                            }}
                          >
                            {isSelected ? (
                              <CheckSquare className="h-4 w-4" />
                            ) : (
                              <Square className="h-4 w-4" />
                            )}
                          </button>
                        )}

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="luna-badge luna-badge-secondary">
                              {row.subcategory || "COMMERCIAL"}
                            </span>
                            <span className="luna-badge luna-badge-muted">
                              {row.keep_permanent ? "KEPT" : row.deletion_status || "NONE"}
                            </span>
                          </div>
                          <h3 className="text-highlight mt-2 break-words text-sm font-bold">
                            {row.title || "(No subject)"}
                          </h3>
                          <p
                            className="mt-0.5 text-xs"
                            style={{ color: "var(--text-secondary)" }}
                          >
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
                            className="luna-focus neu-button tap-target luna-btn luna-btn-secondary disabled:opacity-50"
                            style={{ color: "var(--accent)" }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Restore from Trash</span>
                          </button>
                        ) : (
                          isPending && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  scheduleGmailCleanup([row], "APPROVE")
                                }
                                className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Approve Trash</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  scheduleGmailCleanup([row], "REJECT")
                                }
                                className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                              >
                                <X className="h-3.5 w-3.5" />
                                <span>Reject</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  scheduleGmailCleanup([row], "KEEP")
                                }
                                className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                              >
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>Keep Permanently</span>
                              </button>
                            </>
                          )
                        )}
                      </div>
                    </div>

                    <div className="mt-3.5">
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
                      <div className="neu-progress h-1.5 w-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                  </motion.div>
                );
              })
            )}
          </div>
        </section>
      ) : (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="luna-badge luna-badge-muted">
              Explicit decision required
            </span>
            <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
              {totalCount} pending
            </span>
          </div>

          <div className="space-y-2.5">
            {loading && approvalRows.length === 0 ? (
              <div className="space-y-2">
                <div className="luna-skeleton h-24" />
                <div className="luna-skeleton h-24" />
              </div>
            ) : approvalRows.length === 0 ? (
              <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-3 p-5">
                <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
                  No pending approvals for this Telegram profile.
                </span>
                <button
                  type="button"
                  onClick={handleRunScan}
                  disabled={scanning}
                  className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{scanning ? "Triaging..." : "Triage Telegram"}</span>
                </button>
              </div>
            ) : (
              approvalRows.map((item) => {
                const meta = getApprovalMeta(item.proposed_action);
                return (
                  <motion.div
                    key={item.id}
                    layout="position"
                    className="luna-card neu-card flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="luna-badge luna-badge-primary">
                          {item.proposed_action}
                        </span>
                        <span
                          className="font-mono-code text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          ID: {item.target_id}
                        </span>
                      </div>
                      <h3 className="text-highlight break-words text-sm font-bold">
                        {item.target_name}
                      </h3>
                      <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                        {item.ai_reasoning}
                      </p>
                      <p className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {meta.note}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() =>
                          meta.isDestructive
                            ? setConfirmExitItem(item)
                            : executeApprovalDirect(item, "APPROVE")
                        }
                        className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
                      >
                        {meta.isDestructive ? (
                          <LogOut className="h-3.5 w-3.5" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        <span>{meta.buttonLabel}</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(busyKey)}
                        onClick={() => executeApprovalDirect(item, "REJECT")}
                        className="luna-focus neu-button tap-target luna-btn luna-btn-secondary disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Dismiss</span>
                      </button>
                    </div>
                  </motion.div>
                );
              })
            )}
          </div>
        </section>
      )}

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

      {/* Bulk Cleanup Bar (Gmail) */}
      <AnimatePresence>
        {isGmail && selectMode && selectedIds.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated fixed right-3 bottom-4 left-3 z-40 mx-auto flex max-w-lg flex-wrap items-center justify-between gap-2.5 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3"
          >
            <span className="luna-count text-xs font-semibold">
              {selectedIds.length} selected
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => scheduleGmailCleanup(selectedRows, "KEEP")}
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-surface"
              >
                Keep
              </button>
              <button
                type="button"
                onClick={() => scheduleGmailCleanup(selectedRows, "APPROVE")}
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
              >
                Approve Trash ({selectedIds.length})
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Telegram EXIT_GROUP Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmExitItem)}
        title={`Leave "${confirmExitItem?.target_name || "group"}"?`}
        message="This leaves the Telegram group or channel on your account. Confirming opens a 5-second Undo window before executing."
        confirmLabel="Confirm Leave"
        onCancel={() => setConfirmExitItem(null)}
        onConfirm={() => scheduleTelegramExitApproval(confirmExitItem)}
      />
    </div>
  );
}
