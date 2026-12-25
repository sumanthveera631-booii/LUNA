import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Mail,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Server,
  Trash2,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { TelegramAuthModal } from "../components/TelegramAuthModal.jsx";
import { ConfirmDialog } from "../components/ui/ConfirmDialog.jsx";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { formatShortDate } from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";
import { AuditLogPanel } from "./AuditLog.jsx";

export default function Settings() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") === "audit" ? "audit" : "accounts";

  const {
    activeGmail,
    activeTelegram,
    gmailProfiles,
    telegramProfiles,
    switching,
    setActivePlatform,
    switchProfile,
    addGmailProfile,
    activateSavedTelegramProfile,
    removeProfile,
  } = useProfiles();
  const { enqueueTelegramCall, loadTelegramEntities, refreshStats, pushNotice } =
    useLunaData();

  const [autoCleanup, setAutoCleanup] = useState(false);
  const [retentionDays, setRetentionDays] = useState(90);
  const [scheduler, setScheduler] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [addingGmail, setAddingGmail] = useState(false);
  const [tgModalOpen, setTgModalOpen] = useState(false);
  const [tgReconnectTarget, setTgReconnectTarget] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [triggerBusy, setTriggerBusy] = useState("");
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);
  const [error, setError] = useState("");

  const setTab = (tab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "audit") next.set("tab", "audit");
    else next.delete("tab");
    setSearchParams(next);
  };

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

  const handleAddGmail = async () => {
    setAddingGmail(true);
    setError("");
    try {
      await addGmailProfile();
      pushNotice("Gmail account connected and activated.", "info");
    } catch (err) {
      setError(err.message || "Failed to connect Gmail account.");
    } finally {
      setAddingGmail(false);
    }
  };

  const handleSwitch = async (platform, accountKey) => {
    setError("");
    try {
      await switchProfile(platform, accountKey);
      pushNotice(`Switched active ${platform} account.`, "info");
    } catch (err) {
      setError(err.message || "Failed to switch account.");
    }
  };

  const handleTelegramAuthenticated = async (res) => {
    if (res?.profile) {
      await activateSavedTelegramProfile(res.profile);
    }
    if (res?.account_key) {
      await Promise.all([
        loadTelegramEntities({ accountKey: res.account_key, force: true }),
        refreshStats({
          platform: "telegram",
          accountKey: res.account_key,
          silent: true,
        }),
      ]);
      await loadSettings();
      pushNotice(
        `Telegram account ${res.display_name || res.account_key} connected and syncing.`,
        "info"
      );
    }
  };

  const handleConfirmRemove = async () => {
    if (!confirmRemove) return;
    const { platform, accountKey } = confirmRemove;
    setConfirmRemove(null);
    setError("");
    try {
      await removeProfile(platform, accountKey);
      pushNotice(`Removed ${platform} account ${accountKey}.`, "info");
    } catch (err) {
      setError(err.message || "Failed to remove account.");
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
        secondaryAction={
          activeTab === "accounts"
            ? {
                label: "Refresh",
                onClick: loadSettings,
                disabled: loading,
                spinning: loading,
              }
            : null
        }
      />

      {/* Settings Navigation Tabs */}
      <div className="neu-inset inline-flex gap-1 p-1">
        <button
          type="button"
          onClick={() => setTab("accounts")}
          className="luna-focus tap-target-sm-md rounded-lg px-3.5 py-1.5 text-xs font-semibold"
          style={{
            backgroundColor:
              activeTab === "accounts" ? "var(--primary)" : "transparent",
            color:
              activeTab === "accounts" ? "#FFFFFF" : "var(--text-secondary)",
          }}
        >
          Accounts & Policy
        </button>
        <button
          type="button"
          onClick={() => setTab("audit")}
          className="luna-focus tap-target-sm-md inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold"
          style={{
            backgroundColor:
              activeTab === "audit" ? "var(--primary)" : "transparent",
            color: activeTab === "audit" ? "#FFFFFF" : "var(--text-secondary)",
          }}
        >
          <ScrollText className="h-3.5 w-3.5" />
          <span>Audit Log</span>
        </button>
      </div>

      {activeTab === "audit" ? (
        <AuditLogPanel embedded />
      ) : (
        <>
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

          {/* Separate Gmail & Telegram Account Lists */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Gmail Accounts */}
            <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mail className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <h3 className="text-highlight text-sm font-bold">
                    Gmail accounts
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={handleAddGmail}
                  disabled={addingGmail || switching}
                  className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{addingGmail ? "Connecting..." : "Add Gmail"}</span>
                </button>
              </div>

              {gmailProfiles.length === 0 ? (
                <div
                  className="neu-inset p-4 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  No Gmail accounts connected yet. Click Add Gmail to authenticate via Google OAuth.
                </div>
              ) : (
                <div className="space-y-2">
                  {gmailProfiles.map((profile) => {
                    const isActive =
                      activeGmail?.account_key === profile.account_key;
                    return (
                      <div
                        key={profile.account_key}
                        className="neu-inset flex items-center justify-between gap-2 p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold">
                              {profile.account_key}
                            </span>
                            {isActive && (
                              <span className="luna-badge luna-badge-primary">
                                Active
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {!isActive && (
                            <button
                              type="button"
                              disabled={switching}
                              onClick={() =>
                                handleSwitch("gmail", profile.account_key)
                              }
                              className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              <span>Use</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={switching}
                            aria-label={`Remove ${profile.account_key}`}
                            onClick={() =>
                              setConfirmRemove({
                                platform: "gmail",
                                accountKey: profile.account_key,
                                label: profile.account_key,
                              })
                            }
                            className="luna-focus neu-chip inline-flex h-8 w-8 items-center justify-center disabled:opacity-50"
                            style={{
                              backgroundColor: "var(--surface-secondary)",
                              color: "var(--text-muted)",
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Telegram Accounts */}
            <section className="luna-card neu-card space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MessageSquare
                    className="h-4 w-4"
                    style={{ color: "var(--accent)" }}
                  />
                  <h3 className="text-highlight text-sm font-bold">
                    Telegram accounts
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTgReconnectTarget(null);
                    setTgModalOpen(true);
                  }}
                  disabled={switching}
                  className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Telegram account</span>
                </button>
              </div>

              {telegramProfiles.length === 0 ? (
                <div
                  className="neu-inset p-4 text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  No Telegram accounts connected yet. Click Add Telegram account to sign in with your phone number.
                </div>
              ) : (
                <div className="space-y-2">
                  {telegramProfiles.map((profile) => {
                    const isActive =
                      activeTelegram?.account_key === profile.account_key;
                    const label = profile.display_name || profile.account_key;
                    return (
                      <div
                        key={profile.account_key}
                        className="neu-inset flex items-center justify-between gap-2 p-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold">
                              {label}
                            </span>
                            {isActive && (
                              <span className="luna-badge luna-badge-primary">
                                Active
                              </span>
                            )}
                          </div>
                          <div
                            className="font-mono-code text-[10px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            ID: {profile.account_key}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {!isActive && (
                            <button
                              type="button"
                              disabled={switching}
                              onClick={() =>
                                handleSwitch("telegram", profile.account_key)
                              }
                              className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary disabled:opacity-50"
                            >
                              <Check className="h-3 w-3" />
                              <span>Use</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={switching}
                            aria-label={`Reconnect ${label}`}
                            onClick={() => {
                              setTgReconnectTarget(profile);
                              setTgModalOpen(true);
                            }}
                            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary disabled:opacity-50"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>Reconnect</span>
                          </button>
                          <button
                            type="button"
                            disabled={switching}
                            aria-label={`Remove ${label}`}
                            onClick={() =>
                              setConfirmRemove({
                                platform: "telegram",
                                accountKey: profile.account_key,
                                label,
                              })
                            }
                            className="luna-focus neu-chip inline-flex h-8 w-8 items-center justify-center disabled:opacity-50"
                            style={{
                              backgroundColor: "var(--surface-secondary)",
                              color: "var(--text-muted)",
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                Telegram sign-in routes are restricted to localhost because LUNA has no user authentication layer.
              </p>
            </section>
          </div>

          {/* Commercial Retention Policy */}
          <form onSubmit={handleSave} className="luna-card neu-card space-y-5 p-4 sm:p-5">
            <h3 className="text-highlight text-sm font-bold">Cleanup policy</h3>

            <label className="flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold">Auto-cleanup (approved only)</div>
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  Moves only user-approved commercial emails to Gmail Trash after retention; Sent and unclassified mail is never eligible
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
        </>
      )}

      <ConfirmDialog
        open={Boolean(confirmRemove)}
        title={`Remove ${confirmRemove?.label || "account"}?`}
        message={
          confirmRemove?.platform === "telegram"
            ? "This logs out the Telegram session (when active), deletes the local session file, and removes this profile from LUNA."
            : "This disconnects the saved token file from LUNA and removes this profile from the switcher."
        }
        confirmLabel="Remove Account"
        onCancel={() => setConfirmRemove(null)}
        onConfirm={handleConfirmRemove}
      />

      <TelegramAuthModal
        open={tgModalOpen}
        reconnectProfile={tgReconnectTarget}
        onClose={() => {
          setTgModalOpen(false);
          setTgReconnectTarget(null);
        }}
        onAuthenticated={handleTelegramAuthenticated}
        onOpenChats={() => {
          setActivePlatform("telegram");
          navigate("/telegram");
        }}
      />
    </div>
  );
}
