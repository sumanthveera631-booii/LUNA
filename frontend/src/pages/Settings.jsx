import { useCallback, useEffect, useState } from "react";
import { Mail, MessageSquare, Play, RefreshCw, Save, Server, Unlink } from "lucide-react";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";

export default function Settings() {
  const [autoCleanup, setAutoCleanup] = useState(false);
  const [retentionDays, setRetentionDays] = useState(90);
  const [accounts, setAccounts] = useState(null);
  const [gmailEmailInput, setGmailEmailInput] = useState("");
  const [accountBusy, setAccountBusy] = useState("");
  const [scheduler, setScheduler] = useState(null);
  const [saving, setSaving] = useState(false);
  const [triggerBusy, setTriggerBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    setError("");
    try {
      const [sched, acct] = await Promise.all([
        apiRequest("/api/scheduler/status"),
        apiRequest("/api/accounts/status"),
      ]);
      setScheduler(sched);
      setAccounts(acct);
      const resolvedEmail =
        acct?.settings?.active_gmail_email || acct?.gmail?.email || "";
      setGmailEmailInput(resolvedEmail);
    } catch (err) {
      setError(err.message || "Failed to fetch settings or account status.");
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
        if (data[0].active_gmail_email) {
          setGmailEmailInput((prev) => prev || data[0].active_gmail_email);
        }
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
        `Saved settings: auto_cleanup_enabled=${updated.auto_cleanup_enabled}, retention=${updated.commercial_retention_days}d`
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

  const handleSaveGmailEmail = async (e) => {
    e.preventDefault();
    setAccountBusy("save-email");
    setError("");
    setFeedback("");
    try {
      const res = await apiRequest("/api/accounts/gmail/save-email", {
        method: "POST",
        body: JSON.stringify({ email: gmailEmailInput }),
      });
      setFeedback(`Updated active Gmail deep-link email to ${res.active_gmail_email}`);
      await loadSettings();
    } catch (err) {
      setError(err.message || "Failed to save Gmail email.");
    } finally {
      setAccountBusy("");
    }
  };

  const handleSwitchGmail = async () => {
    setAccountBusy("switch-gmail");
    setError("");
    setFeedback("");
    try {
      const res = await apiRequest("/api/accounts/gmail/switch", {
        method: "POST",
      });
      setFeedback(`Connected Gmail account: ${res.email}`);
      await loadSettings();
    } catch (err) {
      setError(err.message || "Failed to switch Gmail account.");
    } finally {
      setAccountBusy("");
    }
  };

  const handleDisconnectTelegram = async () => {
    setAccountBusy("disconnect-tg");
    setError("");
    setFeedback("");
    try {
      await apiRequest("/api/accounts/telegram/disconnect", {
        method: "POST",
      });
      setFeedback("Telegram session disconnected. Run python -m app.connectors.telegram_client to sign in again.");
      await loadSettings();
    } catch (err) {
      setError(err.message || "Failed to disconnect Telegram session.");
    } finally {
      setAccountBusy("");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
          Settings &amp; Workers
        </h2>
        <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          Configure commercial retention policy, inspect APScheduler jobs, and run manual triggers.
        </p>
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

      {/* Connected Accounts */}
      <section className="luna-card neu-card space-y-5 rounded-xl p-5">
        <h3 className="text-highlight inline-block text-sm font-semibold">
          Connected Accounts
        </h3>

        {/* Gmail Account */}
        <div className="neu-inset space-y-3 rounded-xl p-4" style={{ backgroundColor: "var(--surface-secondary)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4" style={{ color: "var(--accent)" }} />
              <span className="text-sm font-medium">Gmail Account</span>
            </div>
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
              {accounts?.gmail?.connected
                ? `Connected: ${accounts.gmail.email}`
                : "Not Connected"}
            </span>
          </div>

          <form onSubmit={handleSaveGmailEmail} className="flex flex-wrap items-center gap-2.5">
            <input
              type="email"
              value={gmailEmailInput}
              onChange={(e) => setGmailEmailInput(e.target.value)}
              placeholder="active.account@gmail.com"
              aria-label="Active Gmail email"
              className="luna-focus neu-inset flex-1 min-w-[220px] px-3 py-2 text-xs placeholder:text-[var(--text-muted)]"
              style={{
                backgroundColor: "var(--surface)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={Boolean(accountBusy) || !gmailEmailInput.trim()}
              className="luna-focus neu-button inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--surface)",
                color: "var(--text-primary)",
              }}
            >
              <Save className="h-3.5 w-3.5" />
              <span>{accountBusy === "save-email" ? "Saving..." : "Save Email"}</span>
            </button>
            <button
              type="button"
              disabled={Boolean(accountBusy)}
              onClick={handleSwitchGmail}
              className="luna-focus neu-button inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium disabled:opacity-50"
              style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${accountBusy === "switch-gmail" ? "animate-spin" : ""}`}
              />
              <span>
                {accountBusy === "switch-gmail"
                  ? "Authorizing..."
                  : "Switch / Reconnect Gmail"}
              </span>
            </button>
          </form>
        </div>

        {/* Telegram Account */}
        <div className="neu-inset space-y-3 rounded-xl p-4" style={{ backgroundColor: "var(--surface-secondary)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4" style={{ color: "var(--accent)" }} />
              <span className="text-sm font-medium">Telegram Account</span>
            </div>
            <span className="luna-badge luna-badge-secondary neu-chip font-mono-code">
              {accounts?.telegram?.connected ? "Connected" : "Waiting for login"}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              To sign into a new Telegram account, run{" "}
              <code className="font-mono-code">python -m app.connectors.telegram_client</code>{" "}
              once in your terminal.
            </p>
            <button
              type="button"
              disabled={Boolean(accountBusy) || !accounts?.telegram?.connected}
              onClick={handleDisconnectTelegram}
              className="luna-focus neu-button inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--surface)",
                color: "var(--text-primary)",
              }}
            >
              <Unlink className="h-3.5 w-3.5" />
              <span>
                {accountBusy === "disconnect-tg"
                  ? "Disconnecting..."
                  : "Disconnect Session"}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Commercial Retention Settings */}
      <form onSubmit={handleSave} className="luna-card neu-card space-y-5 rounded-xl p-5">
        <h3 className="text-highlight inline-block text-sm font-semibold">Commercial Cleanup Policy</h3>

        <label className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium">Enable Automatic 90-Day Cleanup</div>
            <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Moves unapproved eligible commercial emails to Gmail Trash after retention window.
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
            Commercial Retention Days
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
        <h3 className="text-highlight inline-block text-sm font-semibold">Manual Triggers</h3>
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
            <span>{triggerBusy === "Triage Gmail" ? "Running..." : "Triage Gmail"}</span>
          </button>

          <button
            type="button"
            disabled={Boolean(triggerBusy)}
            onClick={() => runManualTrigger("Triage Telegram", "/api/triage/telegram")}
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface-secondary)",
            }}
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
              runManualTrigger("Cleanup Cycle", "/api/scheduler/run-cleanup-now")
            }
            className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface-secondary)",
            }}
          >
            <Play className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
            <span>
              {triggerBusy === "Cleanup Cycle" ? "Running..." : "Run Cleanup Cycle Now"}
            </span>
          </button>
        </div>
      </section>

      {/* APScheduler Job List */}
      <section className="luna-card neu-card space-y-4 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-highlight inline-block text-sm font-semibold">APScheduler Background Jobs</h3>
          </div>
          <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
            Telegram: {scheduler?.telegram_polling || "checking"}
          </span>
        </div>

        <div className="neu-inset space-y-1 rounded-lg p-2">
          {(scheduler?.jobs || []).length === 0 ? (
            <div className="p-4 text-xs" style={{ color: "var(--text-secondary)" }}>
              No scheduled jobs reported by backend.
            </div>
          ) : (
            scheduler.jobs.map((job) => (
              <div
                key={job.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
              >
                <span className="font-mono-code font-medium">{job.id}</span>
                <span className="font-mono-code" style={{ color: "var(--text-secondary)" }}>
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
