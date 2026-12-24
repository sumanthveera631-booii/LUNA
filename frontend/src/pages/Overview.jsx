import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Archive,
  Clock,
  Layers,
  Play,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { CATEGORIES, formatShortDate } from "../lib/categories.js";

export default function Overview() {
  const { activePlatform, activeAccountKey } = useProfiles();
  const [stats, setStats] = useState(null);
  const [scanStatus, setScanStatus] = useState(null);
  const [schedulerStatus, setSchedulerStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [lastScanResult, setLastScanResult] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      params.set("platform", activePlatform);
      if (activeAccountKey) {
        params.append("account_key", activeAccountKey);
      }

      const requests = [
        apiRequest(`/api/stats?${params.toString()}`),
        apiRequest("/api/scheduler/status"),
      ];
      if (activePlatform === "gmail") {
        requests.push(apiRequest("/api/scan/status"));
      }

      const [statsRes, schedRes, scanRes] = await Promise.all(requests);
      setStats(statsRes);
      setSchedulerStatus(schedRes);
      setScanStatus(scanRes || null);
    } catch (err) {
      setError(err.message || "Failed to load dashboard metrics.");
    } finally {
      setLoading(false);
    }
  }, [activePlatform, activeAccountKey]);

  useEffect(() => {
    setLastScanResult(null);
    loadData();
  }, [loadData]);

  const handleRunScan = async () => {
    setScanning(true);
    setError("");
    try {
      const endpoint =
        activePlatform === "gmail"
          ? "/api/scan/gmail/historical?batch_size=25"
          : "/api/triage/telegram?limit=15";
      const result = await apiRequest(endpoint, { method: "POST" });
      setLastScanResult(result);
      await loadData();
    } catch (err) {
      setError(err.message || "Scan failed.");
    } finally {
      setScanning(false);
    }
  };

  const latestScan = stats?.latest_scan || scanStatus;
  const totalProcessed = latestScan?.total_processed ?? 0;
  const totalClassified = latestScan?.total_classified ?? 0;
  const totalSkipped = latestScan?.total_skipped ?? 0;
  const scanProgressPct =
    totalProcessed > 0
      ? Math.min(
          100,
          Math.round(((totalClassified + totalSkipped) / totalProcessed) * 100)
        )
      : 0;

  const isGmail = activePlatform === "gmail";
  const kpis = [
    {
      label: "Total Messages",
      value: stats?.total_messages ?? 0,
      sub: isGmail
        ? `Gmail scanned: ${totalProcessed}`
        : `Account: ${activeAccountKey || "None"}`,
      icon: Layers,
    },
    {
      label: "Classified",
      value: isGmail ? totalClassified : stats?.total_messages ?? 0,
      sub: isGmail ? `Skipped: ${totalSkipped}` : "Telegram triage",
      icon: Sparkles,
    },
    {
      label: "Pending Deletions",
      value: stats?.pending_deletions ?? 0,
      sub: `Trashed: ${stats?.trashed_count ?? 0}`,
      icon: Archive,
    },
    {
      label: "Scheduled",
      value: stats?.scheduled_cleanups ?? 0,
      sub: `Failures: ${stats?.scan_failures ?? 0}`,
      icon: Clock,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            Overview
          </h2>
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code uppercase">
            {activePlatform}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleRunScan}
            disabled={scanning}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium transition-opacity disabled:opacity-60"
            style={{
              backgroundColor: "var(--primary)",
              color: "#FFFFFF",
            }}
          >
            <Play className="h-3.5 w-3.5" />
            <span>
              {scanning
                ? "Scanning..."
                : isGmail
                  ? "Scan Inbox"
                  : "Scan Telegram"}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div
          className="neu-card flex items-center gap-2.5 rounded-xl px-4 py-3 text-xs"
          style={{
            backgroundColor: "var(--surface-tertiary)",
            color: "var(--text-primary)",
          }}
        >
          <AlertTriangle
            className="h-4 w-4 shrink-0"
            style={{ color: "var(--accent)" }}
          />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div key={item.label} className="luna-card neu-card rounded-xl p-5">
              <div className="flex items-center justify-between">
                <span
                  className="text-xs font-medium uppercase tracking-wider"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {item.label}
                </span>
                <Icon className="h-4 w-4" style={{ color: "var(--accent)" }} />
              </div>
              <div className="font-mono-code mt-3 text-3xl font-medium">
                {loading && !stats ? "—" : item.value}
              </div>
              <p
                className="font-mono-code mt-1.5 text-xs"
                style={{ color: "var(--text-muted)" }}
              >
                {item.sub}
              </p>
            </div>
          );
        })}
      </div>

      {!loading && stats?.total_messages === 0 && (
        <div className="luna-card neu-card flex flex-wrap items-center justify-between gap-4 rounded-xl p-5">
          <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
            No {isGmail ? "Gmail" : "Telegram"} items synced for this profile yet.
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
      )}

      {/* Platform Sync Card */}
      {isGmail ? (
        <section className="luna-card neu-card rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-highlight inline-block text-sm font-semibold">
              Inbox Scan
            </h3>
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
              {scanning ? "SCANNING" : latestScan?.status || "IDLE"}
            </span>
          </div>

          <div
            className="neu-progress mt-4 h-2 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--surface-tertiary)" }}
          >
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${
                  scanning ? Math.max(scanProgressPct, 15) : scanProgressPct
                }%`,
                backgroundColor: "var(--accent)",
              }}
            />
          </div>

          <div
            className="font-mono-code mt-3 flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>
              Processed: {totalProcessed} · Classified: {totalClassified} ·
              Skipped: {totalSkipped} · Failed: {latestScan?.total_failed ?? 0}
            </span>
            <span>{formatShortDate(latestScan?.updated_at)}</span>
          </div>

          {lastScanResult && (
            <div
              className="neu-inset font-mono-code mt-3 rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-secondary)",
              }}
            >
              Batch: +{lastScanResult.batch?.classified ?? 0} classified ·{" "}
              {lastScanResult.batch?.skipped ?? 0} skipped
              {lastScanResult.has_more ? " · More queued" : " · Complete"}
            </div>
          )}
        </section>
      ) : (
        lastScanResult && (
          <div
            className="neu-inset font-mono-code rounded-xl p-4 text-xs"
            style={{
              backgroundColor: "var(--surface-secondary)",
              color: "var(--text-secondary)",
            }}
          >
            Telegram scan: {lastScanResult.processed ?? 0} processed ·{" "}
            {lastScanResult.important ?? 0} important ·{" "}
            {lastScanResult.queued_for_approval ?? 0} queued
          </div>
        )
      )}

      {/* 7-Category Breakdown */}
      <section className="luna-card neu-card rounded-xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-highlight inline-block text-sm font-semibold">
            Categories
          </h3>
          <span
            className="font-mono-code text-xs"
            style={{ color: "var(--text-muted)" }}
          >
            Scheduler: {schedulerStatus?.running ? "ACTIVE" : "STOPPED"} ·{" "}
            {isGmail
              ? `Gmail: ${activeAccountKey || "None"}`
              : `Telegram: ${schedulerStatus?.telegram_polling || "unknown"}`}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {CATEGORIES.map((cat) => {
            const count = stats?.category_counts?.[cat.key] ?? 0;
            return (
              <div
                key={cat.key}
                className="luna-card-muted flex items-center justify-between rounded-lg p-3.5"
              >
                <span className={`luna-badge neu-chip ${cat.badgeClass}`}>
                  {cat.label}
                </span>
                <span className="font-mono-code text-xl font-medium">
                  {count}
                </span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
