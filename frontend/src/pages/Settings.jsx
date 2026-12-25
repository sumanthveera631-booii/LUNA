import { useCallback, useEffect, useState } from "react";
import { Mail, MessageSquare, Play, Save, Server } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

export default function Settings() {
  const { activeGmail, activeTelegram, gmailProfiles, telegramProfiles } =
    useProfiles();
  const { enqueueTelegramCall, pushNotice } = useLunaData();

  const [autoCleanup, setAutoCleanup] = useState(false);
  const [retentionDays, setRetentionDays] = useState(90);
  const [scheduler, setScheduler] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [triggerBusy, setTriggerBusy] = useState("");
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const sched = await apiRequest("/api/scheduler/status");
      setScheduler(sched);
      setLastRefreshedAt(Date.now());
    } catch (err) {
      setError(err.message || "Failed to fetch scheduler status.");
    }

    if (supabase) {
      const { data } = await supabase
        .from("luna_settings")
        .select("*")
        .eq("id", 1)
        .limit(1);
      if (data?.[0]) {
        setAutoCleanup(Boolean(data[0].auto_cleanup_enabled));
        setRetentionDays(Number(data[0].commercial_retention_days || 90));
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const updated = await apiRequest("/api/settings/cleanup", {
        method: "POST",
        body: JSON.stringify({
          auto_cleanup_enabled: autoCleanup,
          commercial_retention_days: Math.max(1, Number(retentionDays) || 90),
        }),
      });
      pushNotice(
        `Saved policy: auto=${updated.auto_cleanup_enabled}, retention=${updated.commercial_retention_days}d`,
        "info"
      );
    } catch (err) {
      setError(err.message || "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  };

  const runManualTrigger = async (key, fn) => {
    setTriggerBusy(key);
    setError("");
    try {
      await fn();
      pushNotice(`${key} completed.`, "info");
      await loadSettings();
    } catch (err) {
      setError(err.message || `${key} failed.`);
    } finally {
      setTriggerBusy("");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Settings"
        lastRefreshedAt={lastRefreshedAt}
        secondaryAction={{
          label: "Refresh",
          onClick: loadSettings,
          disabled: loading,
          spinning: loading,
        }}
      />

      {error && (
        <div
          className="luna-card neu-card flex items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadSettings}
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      {/* Active Profiles Summary */}
      <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-highlight text-sm font-bold">Active profiles</h3>
          <span className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
            Manage accounts from the navigation drawer
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="neu-inset flex items-center justify-between gap-3 p-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <Mail className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold">
                  {activeGmail?.account_key || "Not connected"}
                </div>
                <div className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {gmailProfiles.length} Gmail saved
                </div>
              </div>
            </div>
            <span className="luna-badge luna-badge-primary">
              {activeGmail ? "ACTIVE" : "NONE"}
            </span>
          </div>

          <div className="neu-inset flex items-center justify-between gap-3 p-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <MessageSquare className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold">
                  {activeTelegram?.display_name ||
                    activeTelegram?.account_key ||
                    "Waiting for login"}
                </div>
                <div className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {telegramProfiles.length} Telegram saved
                </div>
              </div>
            </div>
            <span className="luna-badge luna-badge-secondary">
              {activeTelegram ? "ACTIVE" : "NONE"}
            </span>
          </div>
        </div>
      </section>

      {/* Commercial Retention Policy */}
      <form onSubmit={handleSave} className="luna-card neu-card space-y-5 p-4 sm:p-5">
        <h3 className="text-highlight text-sm font-bold">Cleanup policy</h3>

        <label className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold">Auto-cleanup</div>
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Moves unapproved commercial emails to Gmail Trash after retention
            </div>
          </div>
          <input
            type="checkbox"
            checked={autoCleanup}
            onChange={(e) => setAutoCleanup(e.target.checked)}
            className="h-5 w-5 shrink-0"
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <div>
          <label
            htmlFor="retention-days"
            className="block text-xs font-semibold"
            style={{ color: "var(--text-secondary)" }}
          >
            Retention (days)
          </label>
          <input
            id="retention-days"
            type="number"
            min={1}
            value={retentionDays}
            onChange={(e) => setRetentionDays(Number(e.target.value))}
            className="luna-focus neu-inset font-mono-code tap-target mt-1.5 w-40 px-3 py-2 text-base md:text-sm"
            style={{ backgroundColor: "var(--surface)" }}
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          <span>{saving ? "Saving..." : "Save policy"}</span>
        </button>
      </form>

      {/* Manual Runs */}
      <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
        <h3 className="text-highlight text-sm font-bold">Manual triggers</h3>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={Boolean(triggerBusy) || !activeGmail}
            onClick={() =>
              runManualTrigger("Triage Gmail", () =>
                apiRequest(
                  `/api/triage/gmail?limit=10&account_key=${encodeURIComponent(
                    activeGmail.account_key
                  )}`,
                  { method: "POST" }
                )
              )
            }
            className="luna-focus neu-button tap-target luna-btn luna-btn-secondary disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Triage Gmail" ? "Running..." : "Triage Gmail"}
            </span>
          </button>

          <button
            type="button"
            disabled={Boolean(triggerBusy) || !activeTelegram}
            onClick={() =>
              runManualTrigger("Triage Telegram", () =>
                enqueueTelegramCall(() =>
                  apiRequest(
                    `/api/triage/telegram?limit=15&account_key=${encodeURIComponent(
                      activeTelegram.account_key
                    )}`,
                    { method: "POST" }
                  )
                )
              )
            }
            className="luna-focus neu-button tap-target luna-btn luna-btn-secondary disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Triage Telegram" ? "Running..." : "Triage Telegram"}
            </span>
          </button>

          <button
            type="button"
            disabled={Boolean(triggerBusy)}
            onClick={() =>
              runManualTrigger("Cleanup Cycle", () =>
                apiRequest("/api/scheduler/run-cleanup-now", { method: "POST" })
              )
            }
            className="luna-focus neu-button tap-target luna-btn luna-btn-secondary disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Cleanup Cycle"
                ? "Running..."
                : "Run Cleanup Cycle"}
            </span>
          </button>
        </div>
      </section>

      {/* APScheduler Job List */}
      <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-highlight text-sm font-bold">Background jobs</h3>
          </div>
          <span className="luna-badge luna-badge-primary">
            Telegram: {scheduler?.telegram_polling || "checking"}
          </span>
        </div>

        <div className="neu-inset space-y-1 p-2">
          {(scheduler?.jobs || []).length === 0 ? (
            <div className="p-4 text-xs" style={{ color: "var(--text-secondary)" }}>
              No active jobs.
            </div>
          ) : (
            scheduler.jobs.map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-xs"
              >
                <span className="font-mono-code font-semibold">{job.id}</span>
                <span className="font-mono-code" style={{ color: "var(--text-secondary)" }}>
                  Next: {formatShortDate(job.next_run_time)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
