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
import { apiRequest } from "../lib/api.js";
import { CATEGORIES, formatShortDate } from "../lib/categories.js";

export default function Overview() {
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
      const [statsRes, scanRes, schedRes] = await Promise.all([
        apiRequest("/api/stats"),
        apiRequest("/api/scan/status"),
        apiRequest("/api/scheduler/status"),
      ]);
      setStats(statsRes);
      setScanStatus(scanRes);
      setSchedulerStatus(schedRes);
    } catch (err) {
      setError(err.message || "Failed to load dashboard metrics.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleHistoricalScan = async () => {
    setScanning(true);
    setError("");
    try {
      const result = await apiRequest("/api/scan/gmail/historical?batch_size=25", {
        method: "POST",
      });
      setLastScanResult(result);
      await loadData();
    } catch (err) {
      setError(err.message || "Historical scan failed.");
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
      ? Math.min(100, Math.round(((totalClassified + totalSkipped) / totalProcessed) * 100))
      : 0;

  const kpis = [
    {
      label: "Total Messages",
      value: stats?.total_messages ?? 0,
      sub: `Scanned: ${totalProcessed}`,
      icon: Layers,
    },
    {
      label: "Classified",
      value: totalClassified || stats?.total_messages || 0,
      sub: `Skipped duplicates: ${totalSkipped}`,
      icon: Sparkles,
    },
    {
      label: "Pending Deletions",
      value: stats?.pending_deletions ?? 0,
      sub: `Trashed: ${stats?.trashed_count ?? 0}`,
      icon: Archive,
    },
    {
      label: "Scheduled Cleanups",
      value: stats?.scheduled_cleanups ?? 0,
      sub: `Failures: ${stats?.scan_failures ?? 0}`,
      icon: Clock,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            Command Overview
          </h2>
          <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
            Live triage telemetry across Gmail, Telegram, and the 90-day cleanup lifecycle.
          </p>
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
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={handleHistoricalScan}
            disabled={scanning}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium transition-opacity disabled:opacity-60"
            style={{
              backgroundColor: "var(--primary)",
              color: "#FFFFFF",
            }}
          >
            <Play className="h-3.5 w-3.5" />
            <span>{scanning ? "Scanning Batch..." : "Run Historical Scan"}</span>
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
          <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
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
              <p className="font-mono-code mt-1.5 text-xs" style={{ color: "var(--text-muted)" }}>
                {item.sub}
              </p>
            </div>
          );
        })}
      </div>

      {/* Historical Scan Progress */}
      <section className="luna-card neu-card rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-highlight inline-block text-sm font-semibold">Historical Inbox Scanner</h3>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
              Checkpointed Gmail pagination via <span className="font-mono-code">scan_jobs</span>
            </p>
          </div>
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
              width: `${scanning ? Math.max(scanProgressPct, 15) : scanProgressPct}%`,
              backgroundColor: "var(--accent)",
            }}
          />
        </div>

        <div
          className="font-mono-code mt-3 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          <span>
            Processed: {totalProcessed} · Classified: {totalClassified} · Skipped: {totalSkipped} · Failed:{" "}
            {latestScan?.total_failed ?? 0}
          </span>
          <span>Updated: {formatShortDate(latestScan?.updated_at)}</span>
        </div>

        {lastScanResult && (
          <div
            className="neu-inset font-mono-code mt-3 rounded-lg p-3 text-xs"
            style={{
              backgroundColor: "var(--surface-secondary)",
              color: "var(--text-secondary)",
            }}
          >
            Last batch — processed {lastScanResult.batch?.processed ?? 0}, classified{" "}
            {lastScanResult.batch?.classified ?? 0}, skipped {lastScanResult.batch?.skipped ?? 0}, has_more:{" "}
            {String(lastScanResult.has_more)}
          </div>
        )}
      </section>

      {/* 7-Category Breakdown */}
      <section className="luna-card neu-card rounded-xl p-5">
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-highlight inline-block text-sm font-semibold">7-Category Taxonomy Distribution</h3>
          <span className="font-mono-code text-xs" style={{ color: "var(--text-muted)" }}>
            Scheduler: {schedulerStatus?.running ? "ACTIVE" : "STOPPED"} · Telegram:{" "}
            {schedulerStatus?.telegram_polling || "unknown"}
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
                <div>
                  <span className={`luna-badge neu-chip ${cat.badgeClass}`}>{cat.label}</span>
                  <p className="font-mono-code mt-2 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {cat.key}
                  </p>
                </div>
                <span className="font-mono-code text-xl font-medium">{count}</span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
