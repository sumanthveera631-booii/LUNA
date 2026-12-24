import { useCallback, useEffect, useState } from "react";
import { Mail, MessageSquare, Play, Save, Server } from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

export default function Settings() {
  const { activeGmail, activeTelegram, gmailProfiles, telegramProfiles } =
    useProfiles();
  const [autoCleanup, setAutoCleanup] = useState(false);
  const [retentionDays, setRetentionDays] = useState(90);
  const [scheduler, setScheduler] = useState(null);
  const [saving, setSaving] = useState(false);
  const [triggerBusy, setTriggerBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    setError("");
    try {
      const sched = await apiRequest("/api/scheduler/status");
      setScheduler(sched);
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
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    setFeedback("");
    try {
      const updated = await apiRequest("/api/settings/cleanup", {
        method: "POST",
        body: JSON.stringify({
          auto_cleanup_enabled: autoCleanup,
          commercial_retention_days: Math.max(1, Number(retentionDays) || 90),
        }),
      });
      setFeedback(
        `Saved: auto_cleanup=${updated.auto_cleanup_enabled}, retention=${updated.commercial_retention_days}d`
      );
    } catch (err) {
      setError(err.message || "Failed to save settings.");
    } finally {
      setSaving(false);
    }
  };

  const runManualTrigger = async (key, path) => {
    setTriggerBusy(key);
    setError("");
    setFeedback("");
    try {
      const res = await apiRequest(path, { method: "POST" });
      setFeedback(`${key}: ${JSON.stringify(res)}`);
      await loadSettings();
    } catch (err) {
      setError(err.message || `${key} failed.`);
    } finally {
      setTriggerBusy("");
    }
  };

  return (
    <div className="space-y-6">
      <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
        Settings
      </h2>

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

      {feedback && (
        <div
          className="neu-inset font-mono-code rounded-xl px-4 py-3 text-xs"
          style={{
            backgroundColor: "var(--surface-secondary)",
          }}
        >
          {feedback}
        </div>
      )}

      {/* Active Profiles Summary */}
      <section className="luna-card neu-card space-y-4 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-highlight inline-block text-sm font-semibold">
            Active Profiles
          </h3>
          <span
            className="font-mono-code text-xs"
            style={{ color: "var(--text-muted)" }}
          >
            Switch or add accounts from the top header
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div
            className="neu-inset flex items-center justify-between rounded-xl p-3.5"
            style={{ backgroundColor: "var(--surface-secondary)" }}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <Mail
                className="h-4 w-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium">
                  {activeGmail?.account_key || "Not connected"}
                </div>
                <div
                  className="font-mono-code text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {gmailProfiles.length} Gmail saved
                </div>
              </div>
            </div>
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
              {activeGmail ? "ACTIVE" : "NONE"}
            </span>
          </div>

          <div
            className="neu-inset flex items-center justify-between rounded-xl p-3.5"
            style={{ backgroundColor: "var(--surface-secondary)" }}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <MessageSquare
                className="h-4 w-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <div className="min-w-0">
                <div className="truncate text-xs font-medium">
                  {activeTelegram?.display_name ||
                    activeTelegram?.account_key ||
                    "Waiting for login"}
                </div>
                <div
                  className="font-mono-code text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {telegramProfiles.length} Telegram saved
                </div>
              </div>
            </div>
            <span className="luna-badge luna-badge-secondary neu-chip font-mono-code">
              {activeTelegram ? "ACTIVE" : "NONE"}
            </span>
          </div>
        </div>
      </section>

      {/* Commercial Retention Settings */}
      <form
        onSubmit={handleSave}
        className="luna-card neu-card space-y-5 rounded-xl p-5"
      >
        <h3 className="text-highlight inline-block text-sm font-semibold">
          Cleanup Policy
        </h3>

        <label className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium">Auto-cleanup</div>
            <div
              className="text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              Moves unapproved commercial emails to Gmail Trash after retention
            </div>
          </div>
          <input
            type="checkbox"
            checked={autoCleanup}
            onChange={(e) => setAutoCleanup(e.target.checked)}
            className="h-4 w-4"
            style={{ accentColor: "var(--accent)" }}
          />
        </label>

        <div>
          <label
            htmlFor="retention-days"
            className="block text-xs font-medium uppercase tracking-wider"
            style={{ color: "var(--text-secondary)" }}
          >
            Retention (Days)
          </label>
          <input
            id="retention-days"
            type="number"
            min={1}
            value={retentionDays}
            onChange={(e) => setRetentionDays(Number(e.target.value))}
            className="luna-focus neu-inset font-mono-code mt-1.5 w-40 rounded-lg px-3 py-2 text-sm"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium disabled:opacity-50"
          style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
        >
          <Save className="h-3.5 w-3.5" />
          <span>{saving ? "Saving..." : "Save"}</span>
        </button>
      </form>

      {/* Manual Triggers */}
      <section className="luna-card neu-card space-y-4 rounded-xl p-5">
        <h3 className="text-highlight inline-block text-sm font-semibold">
          Manual Runs
        </h3>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={Boolean(triggerBusy)}
            onClick={() => runManualTrigger("Triage Gmail", "/api/triage/gmail")}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface-secondary)",
            }}
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Triage Gmail" ? "Running..." : "Triage Gmail"}
            </span>
          </button>

          <button
            type="button"
            disabled={Boolean(triggerBusy)}
            onClick={() =>
              runManualTrigger("Triage Telegram", "/api/triage/telegram")
            }
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface-secondary)",
            }}
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Triage Telegram"
                ? "Running..."
                : "Triage Telegram"}
            </span>
          </button>

          <button
            type="button"
            disabled={Boolean(triggerBusy)}
            onClick={() =>
              runManualTrigger("Cleanup Cycle", "/api/scheduler/run-cleanup-now")
            }
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface-secondary)",
            }}
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Cleanup Cycle"
                ? "Running..."
                : "Run Cleanup Cycle Now"}
            </span>
          </button>
        </div>
      </section>

      {/* APScheduler Job List */}
      <section className="luna-card neu-card space-y-4 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-highlight inline-block text-sm font-semibold">
              Background Jobs
            </h3>
          </div>
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
            Telegram: {scheduler?.telegram_polling || "checking"}
          </span>
        </div>

        <div className="neu-inset space-y-1 rounded-lg p-2">
          {(scheduler?.jobs || []).length === 0 ? (
            <div
              className="p-4 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              No active jobs.
            </div>
          ) : (
            scheduler.jobs.map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
              >
                <span className="font-mono-code font-medium">{job.id}</span>
                <span
                  className="font-mono-code"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Next run: {formatShortDate(job.next_run_time)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
