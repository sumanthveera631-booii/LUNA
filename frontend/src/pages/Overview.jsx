import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import {
  CATEGORIES,
  GMAIL_GROUPS,
  TELEGRAM_SUGGESTIONS,
  TELEGRAM_TYPES,
  formatShortDate,
} from "../lib/categories.js";

function valOrDash(val, loading) {
  if (loading && val == null) return "—";
  if (val == null) return "—";
  return val;
}

export default function Overview() {
  const navigate = useNavigate();
  const { activePlatform, activeAccountKey, activeGmail, activeTelegram } =
    useProfiles();
  const {
    currentScope,
    schedulerStatus,
    refreshStats,
    loadTelegramEntities,
    pushNotice,
  } = useLunaData();

  const [scanning, setScanning] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [scanError, setScanError] = useState("");
  const [lastResult, setLastResult] = useState(null);

  const isGmail = activePlatform === "gmail";
  const stats = currentScope.stats;
  const statsLoading = currentScope.statsLoading;
  const scanStatus = currentScope.scanStatus;
  const tgEntities = currentScope.telegramEntities;
  const tgLoading = currentScope.telegramLoading;
  const error =
    scanError || currentScope.statsError || currentScope.telegramError;

  const isFirstLoad = isGmail
    ? Boolean(activeGmail) && statsLoading && !stats
    : Boolean(activeTelegram) &&
      ((statsLoading && !stats) || (tgLoading && !tgEntities));

  const handleSync = async () => {
    if (!activeAccountKey) return;
    setScanning(true);
    setScanError("");
    try {
      if (isGmail) {
        const result = await apiRequest(
          `/api/scan/gmail/historical?batch_size=25&folder=ALL&account_key=${encodeURIComponent(
            activeAccountKey
          )}`,
          { method: "POST" }
        );
        setLastResult({ kind: "sync", data: result });
        await refreshStats({
          platform: "gmail",
          accountKey: activeAccountKey,
          silent: true,
        });
        pushNotice(
          `Synced ${
            result?.batch?.saved_metadata ?? result?.batch?.processed ?? 0
          } mail items.`,
          "info"
        );
      } else {
        await loadTelegramEntities({ accountKey: activeAccountKey, force: true });
        await refreshStats({
          platform: "telegram",
          accountKey: activeAccountKey,
          silent: true,
        });
        pushNotice("Synced all Telegram dialogs.", "info");
      }
    } catch (err) {
      setScanError(err.message || "Sync failed.");
    } finally {
      setScanning(false);
    }
  };

  const handleClassifyBatch = async () => {
    if (!activeAccountKey || !isGmail) return;
    setClassifying(true);
    setScanError("");
    try {
      const result = await apiRequest(
        `/api/classify/gmail?batch_size=15&account_key=${encodeURIComponent(
          activeAccountKey
        )}`,
        { method: "POST" }
      );
      setLastResult({ kind: "classify", data: result });
      await refreshStats({
        platform: "gmail",
        accountKey: activeAccountKey,
        silent: true,
      });
      pushNotice(`Classified ${result?.classified ?? 0} pending messages.`, "info");
    } catch (err) {
      setScanError(err.message || "Classification failed.");
    } finally {
      setClassifying(false);
    }
  };

  const handleRefresh = async () => {
    if (!activeAccountKey) return;
    setScanError("");
    await refreshStats({
      platform: activePlatform,
      accountKey: activeAccountKey,
      silent: false,
    });
    if (!isGmail) {
      await loadTelegramEntities({ accountKey: activeAccountKey, force: true });
    }
  };

  const totalSynced = stats?.total_messages ?? 0;
  const classifiedCount = stats?.classified_count ?? 0;
  const unclassifiedCount = stats?.unclassified_count ?? 0;
  const pendingReviewCount = stats?.pending_deletions ?? 0;
  const approvedCleanupCount = stats?.approved_deletions ?? 0;
  const trashedCount = stats?.trashed_count ?? 0;

  const tgTotal = tgEntities?.total ?? stats?.telegram_stats?.total ?? null;
  const tgReviewCount =
    tgEntities?.suggestion_counts?.Review ??
    stats?.telegram_stats?.suggestion_counts?.Review ??
    null;
  const tgLeaveCount =
    tgEntities?.suggestion_counts?.Leave ??
    stats?.telegram_stats?.suggestion_counts?.Leave ??
    null;
  const tgKeepCount =
    tgEntities?.suggestion_counts?.Keep ??
    stats?.telegram_stats?.suggestion_counts?.Keep ??
    null;

  // Part B Required 4-Stage Pipeline: Sync, Classify, Review, Clean up
  const stages = isGmail
    ? [
        {
          key: "sync",
          title: "Sync",
          status: scanning
            ? "Syncing..."
            : scanStatus?.status || (totalSynced > 0 ? "READY" : "IDLE"),
          count: valOrDash(stats?.total_messages, statsLoading),
          meta: "All mail folders",
          actionLabel: scanning ? "Syncing..." : "Sync Mail",
          icon: RefreshCw,
          disabled: !activeAccountKey || scanning,
          onAction: handleSync,
        },
        {
          key: "classify",
          title: "Classify",
          status: classifying
            ? "Running..."
            : unclassifiedCount > 0
              ? "PENDING"
              : classifiedCount > 0
                ? "UP TO DATE"
                : "IDLE",
          count: valOrDash(stats?.classified_count, statsLoading),
          meta: `${valOrDash(stats?.unclassified_count, statsLoading)} unclassified`,
          actionLabel: classifying ? "Classifying..." : "Classify Batch",
          icon: Sparkles,
          disabled: !activeAccountKey || classifying || unclassifiedCount === 0,
          onAction: handleClassifyBatch,
        },
        {
          key: "review",
          title: "Review",
          status: pendingReviewCount > 0 ? "ACTION NEEDED" : "CLEAR",
          count: valOrDash(stats?.pending_deletions, statsLoading),
          meta: `${valOrDash(stats?.group_counts?.NEEDS_ATTENTION, statsLoading)} needs attention`,
          actionLabel: "Open All Mail",
          icon: Layers,
          disabled: !activeAccountKey,
          onAction: () => navigate("/inbox"),
        },
        {
          key: "cleanup",
          title: "Clean up",
          status:
            approvedCleanupCount > 0 || trashedCount > 0 ? "ACTIVE" : "READY",
          count: valOrDash(stats?.trashed_count, statsLoading),
          meta: `${valOrDash(stats?.approved_deletions, statsLoading)} approved queued`,
          actionLabel: "Open Cleanup",
          icon: Trash2,
          disabled: !activeAccountKey,
          onAction: () => navigate("/cleanup"),
        },
      ]
    : [
        {
          key: "sync",
          title: "Sync",
          status: scanning || tgLoading ? "Syncing..." : tgTotal != null ? "READY" : "IDLE",
          count: valOrDash(tgTotal, tgLoading || statsLoading),
          meta: `${valOrDash(tgEntities?.archived_count, tgLoading)} archived`,
          actionLabel: scanning ? "Syncing..." : "Sync Dialogs",
          icon: RefreshCw,
          disabled: !activeAccountKey || scanning,
          onAction: handleSync,
        },
        {
          key: "classify",
          title: "Classify",
          status: tgTotal > 0 ? "CLASSIFIED" : "IDLE",
          count: valOrDash(tgKeepCount, tgLoading || statsLoading),
          meta: "Keep recommended",
          actionLabel: "Open Chats",
          icon: Sparkles,
          disabled: !activeAccountKey,
          onAction: () => navigate("/telegram"),
        },
        {
          key: "review",
          title: "Review",
          status: (tgReviewCount ?? 0) > 0 ? "NEEDS REVIEW" : "CLEAR",
          count: valOrDash(tgReviewCount, tgLoading || statsLoading),
          meta: `${valOrDash(currentScope.telegramApprovalCount, statsLoading)} queued`,
          actionLabel: "Review Chats",
          icon: ShieldAlert,
          disabled: !activeAccountKey,
          onAction: () => navigate("/telegram?suggestion=Review"),
        },
        {
          key: "cleanup",
          title: "Clean up",
          status: (tgLeaveCount ?? 0) > 0 ? "SUGGESTED" : "CLEAR",
          count: valOrDash(tgLeaveCount, tgLoading || statsLoading),
          meta: "Leave suggested",
          actionLabel: "Review Leave",
          icon: CheckCircle2,
          disabled: !activeAccountKey,
          onAction: () => navigate("/cleanup"),
        },
      ];

  const scanProcessed = scanStatus?.total_processed ?? 0;
  const scanClassified = scanStatus?.total_classified ?? 0;
  const scanProgressPct =
    scanProcessed > 0
      ? Math.min(100, Math.round((scanClassified / scanProcessed) * 100))
      : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Overview"
        lastRefreshedAt={currentScope.lastRefreshedAt}
        secondaryAction={{
          label: "Refresh",
          onClick: handleRefresh,
          disabled: !activeAccountKey || statsLoading || tgLoading,
          spinning: statsLoading || tgLoading,
        }}
        primaryAction={{
          label: scanning
            ? "Syncing..."
            : isGmail
              ? "Sync Mail"
              : "Sync Dialogs",
          icon: isGmail ? (
            <Play className="h-3.5 w-3.5" />
          ) : (
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
          ),
          onClick: handleSync,
          disabled: !activeAccountKey || scanning,
        }}
      />

      {error && (
        <div
          className="luna-card neu-card flex flex-wrap items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      {!activeAccountKey ? (
        <section className="luna-card neu-card space-y-3 p-5">
          {isGmail ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
                No Gmail account connected. Add an account in Settings to begin.
              </span>
              <Link
                to="/settings"
                className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
              >
                Go to Settings
              </Link>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4" style={{ color: "var(--accent)" }} />
                <h3 className="text-sm font-bold">Connect a Telegram session</h3>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                Authenticate once from the backend terminal to generate an isolated session file:
              </p>
              <pre
                className="neu-inset font-mono-code overflow-x-auto p-3 text-xs"
                style={{ color: "var(--text-primary)" }}
              >
                cd backend && python -m app.connectors.telegram_client
              </pre>
            </>
          )}
        </section>
      ) : isFirstLoad ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-4">
            <div className="luna-skeleton h-36" />
            <div className="luna-skeleton h-36" />
            <div className="luna-skeleton h-36" />
            <div className="luna-skeleton h-36" />
          </div>
          <div className="luna-skeleton h-32 w-full" />
          <div className="luna-skeleton h-48 w-full" />
        </div>
      ) : (
        <>
          {/* 4-Stage Pipeline Cards: Sync, Classify, Review, Clean up */}
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-4">
            {stages.map((stage) => {
              const Icon = stage.icon;
              return (
                <div
                  key={stage.key}
                  className="luna-card neu-card flex flex-col justify-between gap-3 p-4 sm:p-5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">{stage.title}</span>
                      <span className="luna-badge luna-badge-secondary">
                        {stage.status}
                      </span>
                    </div>
                    <div className="luna-count mt-2.5 text-2xl font-bold sm:text-3xl">
                      {stage.count}
                    </div>
                    <p
                      className="font-mono-code mt-1 truncate text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {stage.meta}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={stage.onAction}
                    disabled={stage.disabled}
                    className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary w-full justify-center disabled:opacity-45"
                  >
                    <Icon className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>{stage.actionLabel}</span>
                  </button>
                </div>
              );
            })}
          </div>

          {lastResult && (
            <div
              className="luna-card neu-card font-mono-code p-3.5 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              {lastResult.kind === "sync"
                ? `Sync batch: +${lastResult.data?.batch?.saved_metadata ?? 0} stored · ${
                    lastResult.data?.batch?.skipped ?? 0
                  } skipped${lastResult.data?.has_more ? " · More queued" : " · Complete"}`
                : `Classified: ${lastResult.data?.classified ?? 0} · Remaining pending: ${
                    lastResult.data?.remaining_pending ?? 0
                  }`}
            </div>
          )}

          {/* Profile-Scoped Gmail Sync & Classification Progress */}
          {isGmail && activeGmail && (
            <section className="luna-card neu-card p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-highlight text-sm font-bold">
                    Gmail sync & classification progress
                  </h3>
                  <span className="luna-badge luna-badge-muted max-w-[180px] truncate">
                    {activeGmail.account_key}
                  </span>
                </div>
                <span className="luna-badge luna-badge-primary">
                  {scanning ? "SYNCING" : classifying ? "CLASSIFYING" : scanStatus?.status || "IDLE"}
                </span>
              </div>

              <div className="neu-progress mt-3.5 h-2 w-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${
                      scanning || classifying
                        ? Math.max(scanProgressPct, 12)
                        : scanProgressPct
                    }%`,
                    backgroundColor: "var(--accent)",
                  }}
                />
              </div>

              <div
                className="font-mono-code mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span>
                  Synced: {totalSynced} · Classified: {classifiedCount} · Pending:{" "}
                  {unclassifiedCount} · Failures: {stats?.scan_failures ?? 0}
                </span>
                <span>{formatShortDate(scanStatus?.updated_at)}</span>
              </div>
            </section>
          )}

          {/* Grouped Breakdown */}
          <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-highlight text-sm font-bold">
                {isGmail ? "Mail breakdown" : "Dialog breakdown"}
              </h3>
              <span
                className="font-mono-code text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                Scheduler: {schedulerStatus?.running ? "ACTIVE" : "STOPPED"}
              </span>
            </div>

            {isGmail ? (
              <>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {GMAIL_GROUPS.map((grp) => (
                    <Link
                      key={grp.key}
                      to={`/inbox?group=${grp.key}`}
                      className="luna-focus luna-row flex items-center justify-between gap-2 p-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      <span className="text-xs font-bold">{grp.label}</span>
                      <span className="luna-count text-base font-bold">
                        {valOrDash(stats?.group_counts?.[grp.key], statsLoading)}
                      </span>
                    </Link>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 lg:grid-cols-4">
                  {CATEGORIES.map((cat) => (
                    <Link
                      key={cat.key}
                      to={`/inbox?category=${cat.key}`}
                      className="luna-focus luna-row flex items-center justify-between gap-2 p-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      <span className={`luna-badge ${cat.badgeClass} truncate`}>
                        {cat.label}
                      </span>
                      <span className="luna-count text-base font-bold">
                        {valOrDash(stats?.category_counts?.[cat.key], statsLoading)}
                      </span>
                    </Link>
                  ))}
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {TELEGRAM_TYPES.map((dtype) => (
                    <Link
                      key={dtype}
                      to={`/telegram?type=${dtype}`}
                      className="luna-focus luna-row flex items-center justify-between gap-2 p-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      <span className="luna-badge luna-badge-secondary">
                        {dtype}
                      </span>
                      <span className="luna-count text-base font-bold">
                        {valOrDash(tgEntities?.type_counts?.[dtype], tgLoading)}
                      </span>
                    </Link>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {TELEGRAM_SUGGESTIONS.map((sug) => (
                    <Link
                      key={sug}
                      to={`/telegram?suggestion=${sug}`}
                      className="luna-focus luna-row flex items-center justify-between gap-2 p-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      <span className="text-xs font-bold">{sug}</span>
                      <span className="luna-count text-base font-bold">
                        {valOrDash(
                          tgEntities?.suggestion_counts?.[sug],
                          tgLoading
                        )}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
