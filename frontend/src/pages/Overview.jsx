import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  Clock,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Users,
} from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import {
  CATEGORIES,
  SMART_GROUPS,
  formatShortDate,
} from "../lib/categories.js";

function valOrDash(val, loading) {
  if (loading && val == null) return "—";
  if (val == null) return "—";
  return val;
}

export default function Overview() {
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
  const [scanError, setScanError] = useState("");
  const [lastScanResult, setLastScanResult] = useState(null);

  const isGmail = activePlatform === "gmail";
  const stats = currentScope.stats;
  const statsLoading = currentScope.statsLoading;
  const scanStatus = currentScope.scanStatus;
  const tgEntities = currentScope.telegramEntities;
  const tgLoading = currentScope.telegramLoading;
  const error = scanError || currentScope.statsError || currentScope.telegramError;

  const isFirstLoad = isGmail
    ? Boolean(activeGmail) && statsLoading && !stats
    : Boolean(activeTelegram) &&
      ((statsLoading && !stats) || (tgLoading && !tgEntities));

  const handlePrimaryAction = async () => {
    if (!activeAccountKey) return;
    setScanning(true);
    setScanError("");
    try {
      if (isGmail) {
        const result = await apiRequest(
          `/api/scan/gmail/historical?batch_size=25&account_key=${encodeURIComponent(
            activeAccountKey
          )}`,
          { method: "POST" }
        );
        setLastScanResult(result);
        await refreshStats({
          platform: "gmail",
          accountKey: activeAccountKey,
          silent: true,
        });
      } else {
        await loadTelegramEntities({ accountKey: activeAccountKey, force: true });
        await refreshStats({
          platform: "telegram",
          accountKey: activeAccountKey,
          silent: true,
        });
        pushNotice("Telegram dialogs refreshed.", "info");
      }
    } catch (err) {
      setScanError(err.message || "Operation failed.");
    } finally {
      setScanning(false);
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

  // Gmail scan metrics scoped strictly to the selected Gmail profile's scanStatus
  const totalProcessed = scanStatus?.total_processed ?? 0;
  const totalClassified = scanStatus?.total_classified ?? 0;
  const totalSkipped = scanStatus?.total_skipped ?? 0;
  const scanProgressPct =
    totalProcessed > 0
      ? Math.min(
          100,
          Math.round(((totalClassified + totalSkipped) / totalProcessed) * 100)
        )
      : 0;

  // Telegram distinct metrics (no duplicate "Classified" KPI)
  const unnecessaryCount = tgEntities
    ? (tgEntities.smart_counts?.TRADING_SPAM ?? 0) +
      (tgEntities.smart_counts?.AUTO_ADDED_UNNECESSARY ?? 0)
    : null;

  const kpis = isGmail
    ? [
        {
          label: "Total mail",
          value: valOrDash(stats?.total_messages, statsLoading),
          sub: scanStatus
            ? `Scanned: ${totalProcessed}`
            : activeGmail
              ? "No scans yet"
              : "No Gmail profile",
          icon: Layers,
        },
        {
          label: "Classified",
          value: valOrDash(scanStatus?.total_classified, statsLoading),
          sub: scanStatus ? `Skipped: ${totalSkipped}` : "Selected profile",
          icon: Sparkles,
        },
        {
          label: "Pending deletions",
          value: valOrDash(stats?.pending_deletions, statsLoading),
          sub: `Trashed: ${valOrDash(stats?.trashed_count, statsLoading)}`,
          icon: Archive,
        },
        {
          label: "Scheduled",
          value: valOrDash(stats?.scheduled_cleanups, statsLoading),
          sub: `Failures: ${valOrDash(stats?.scan_failures, statsLoading)}`,
          icon: Clock,
        },
      ]
    : [
        {
          label: "Synced messages",
          value: valOrDash(stats?.total_messages, statsLoading),
          sub: "Indexed in Supabase",
          icon: Layers,
        },
        {
          label: "Dialogs & bots",
          value: tgEntities
            ? tgEntities.hasMoreCap
              ? "300+"
              : tgEntities.total
            : "—",
          sub: tgEntities?.hasMoreCap ? "300 dialog cap" : "Loaded once per profile",
          icon: Users,
        },
        {
          label: "Unnecessary groups",
          value: valOrDash(unnecessaryCount, tgLoading),
          sub: "Trading & auto-added",
          icon: ShieldAlert,
        },
        {
          label: "Pending approvals",
          value: valOrDash(currentScope.telegramApprovalCount, statsLoading),
          sub: "Staged in queue",
          icon: Clock,
        },
      ];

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
            ? isGmail
              ? "Scanning..."
              : "Refreshing..."
            : isGmail
              ? "Scan Inbox"
              : "Refresh Dialogs",
          icon: isGmail ? (
            <Play className="h-3.5 w-3.5" />
          ) : (
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
          ),
          onClick: handlePrimaryAction,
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

      {/* Telegram Setup Instructions when no Telegram profile is connected */}
      {!isGmail && !activeTelegram ? (
        <section className="luna-card neu-card space-y-3 p-5">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-sm font-bold">Connect a Telegram session</h3>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            No active Telegram profile is connected. Authenticate once from the backend terminal to generate an isolated session file:
          </p>
          <pre
            className="neu-inset font-mono-code overflow-x-auto p-3 text-xs"
            style={{ color: "var(--text-primary)" }}
          >
            cd backend && python -m app.connectors.telegram_client
          </pre>
        </section>
      ) : isFirstLoad ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-4">
            <div className="luna-skeleton h-28" />
            <div className="luna-skeleton h-28" />
            <div className="luna-skeleton h-28" />
            <div className="luna-skeleton h-28" />
          </div>
          <div className="luna-skeleton h-32 w-full" />
          <div className="luna-skeleton h-48 w-full" />
        </div>
      ) : (
        <>
          {/* KPI Grid */}
          <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 xl:grid-cols-4">
            {kpis.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.label} className="luna-card neu-card p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {item.label}
                    </span>
                    <Icon className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                  </div>
                  <div className="luna-count mt-2.5 text-2xl font-bold sm:text-3xl">
                    {item.value}
                  </div>
                  <p
                    className="font-mono-code mt-1 truncate text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.sub}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Empty Sync Prompt */}
          {activeAccountKey && stats && stats.total_messages === 0 && (
            <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
              <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                No {isGmail ? "Gmail" : "Telegram"} messages indexed yet for this profile.
              </span>
              <button
                type="button"
                onClick={handlePrimaryAction}
                disabled={scanning}
                className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{scanning ? "Running..." : isGmail ? "Scan Inbox" : "Refresh Dialogs"}</span>
              </button>
            </div>
          )}

          {/* Profile-Scoped Gmail Scan Progress */}
          {isGmail && activeGmail && (
            <section className="luna-card neu-card p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-highlight text-sm font-bold">
                    Inbox scan progress
                  </h3>
                  <span className="luna-badge luna-badge-muted max-w-[180px] truncate">
                    {activeGmail.account_key}
                  </span>
                </div>
                <span className="luna-badge luna-badge-primary">
                  {scanning ? "SCANNING" : scanStatus?.status || "IDLE"}
                </span>
              </div>

              <div className="neu-progress mt-3.5 h-2 w-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${
                      scanning ? Math.max(scanProgressPct, 12) : scanProgressPct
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
                  Processed: {totalProcessed} · Classified: {totalClassified} · Skipped:{" "}
                  {totalSkipped} · Failed: {scanStatus?.total_failed ?? 0}
                </span>
                <span>{formatShortDate(scanStatus?.updated_at)}</span>
              </div>

              {lastScanResult && (
                <div className="neu-inset font-mono-code mt-3 p-3 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  Batch: +{lastScanResult.batch?.classified ?? 0} classified ·{" "}
                  {lastScanResult.batch?.skipped ?? 0} skipped
                  {lastScanResult.has_more ? " · More queued" : " · Complete"}
                </div>
              )}
            </section>
          )}

          {/* Category / Smart-Group Breakdown */}
          <section className="luna-card neu-card p-4 sm:p-5">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-highlight text-sm font-bold">
                {isGmail ? "Categories" : "Smart groups"}
              </h3>
              <span
                className="font-mono-code text-[11px]"
                style={{ color: "var(--text-muted)" }}
              >
                Scheduler: {schedulerStatus?.running ? "ACTIVE" : "STOPPED"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 lg:grid-cols-4">
              {isGmail
                ? CATEGORIES.map((cat) => (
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
                  ))
                : SMART_GROUPS.map((grp) => (
                    <Link
                      key={grp.key}
                      to={`/telegram?group=${grp.key}`}
                      className="luna-focus luna-row flex items-center justify-between gap-2 p-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      <span className="luna-badge luna-badge-secondary truncate">
                        {grp.label}
                      </span>
                      <span className="luna-count text-base font-bold">
                        {valOrDash(tgEntities?.smart_counts?.[grp.key], tgLoading)}
                      </span>
                    </Link>
                  ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
