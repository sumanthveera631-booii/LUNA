import { useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronDown,
  Mail,
  MessageSquare,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { ConfirmDialog } from "./ui/ConfirmDialog.jsx";
import { useOverlayEffects } from "./ui/OverlayModal.jsx";

function initialFor(value, fallback) {
  const clean = String(value || "").trim();
  return clean ? clean[0].toUpperCase() : fallback;
}

export function ProfileSwitcher({ compact = false }) {
  const {
    activePlatform,
    gmailProfiles,
    telegramProfiles,
    activeGmail,
    activeTelegram,
    switching,
    error,
    switchProfile,
    addGmailProfile,
    removeProfile,
  } = useProfiles();
  const { healthState } = useLunaData();

  const [open, setOpen] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState(null);
  const sheetRef = useRef(null);

  useOverlayEffects({
    open,
    onClose: () => setOpen(false),
    containerRef: sheetRef,
  });

  const currentProfile =
    activePlatform === "gmail" ? activeGmail : activeTelegram;
  const primaryLabel =
    activePlatform === "gmail"
      ? activeGmail?.account_key || "No Gmail connected"
      : activeTelegram?.display_name ||
        activeTelegram?.account_key ||
        "No Telegram session";

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    try {
      await removeProfile(target.platform, target.account_key);
      setConfirmTarget(null);
    } catch {
      // Error surfaced via ProfileContext.
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-label="Open profile switcher"
        title={primaryLabel}
        className={`luna-focus neu-button tap-target-sm-md flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-semibold ${
          compact ? "justify-center px-2" : "w-full justify-between"
        }`}
        style={{
          backgroundColor: "var(--surface-secondary)",
          color: "var(--text-primary)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="neu-chip relative inline-flex h-6 w-6 shrink-0 items-center justify-center text-[11px] font-bold"
            style={{
              backgroundColor: "var(--primary)",
              color: "#FFFFFF",
            }}
          >
            {initialFor(
              primaryLabel,
              activePlatform === "gmail" ? "G" : "T"
            )}
          </span>
          {!compact && (
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold">
                {primaryLabel}
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  aria-label={healthState.label}
                  className={`luna-pulse-dot ${
                    healthState.connected ? "is-live" : ""
                  }`}
                />
                <span
                  className="font-mono-code truncate text-[10px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {healthState.label}
                </span>
              </div>
            </div>
          )}
        </div>

        {!compact && (
          <ChevronDown
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
        )}
      </button>

      <AnimatePresence>
        {open && (
          <div className="fixed inset-0 z-[60] flex items-end justify-center md:items-center md:p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setOpen(false)}
              className="fixed inset-0"
              style={{ backgroundColor: "var(--scrim)" }}
            />

            <motion.section
              ref={sheetRef}
              role="dialog"
              aria-modal="true"
              aria-label="Profile switcher"
              tabIndex={-1}
              initial={{ opacity: 0, y: 28, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 20, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              className="luna-surface-elevated relative z-10 max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:max-w-md md:rounded-2xl md:p-6"
            >
              <div className="flex items-center justify-between gap-3 pb-4">
                <div>
                  <h3 className="text-base font-bold">Accounts & Profiles</h3>
                  <p
                    className="font-mono-code mt-0.5 text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {currentProfile ? `Active: ${primaryLabel}` : "No active profile"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close profile switcher"
                  className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface-secondary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {error && (
                <div
                  className="neu-inset mb-4 rounded-xl px-3 py-2 text-xs"
                  style={{
                    backgroundColor: "var(--surface-tertiary)",
                    color: "var(--text-primary)",
                  }}
                >
                  {error}
                </div>
              )}

              {/* Gmail Section */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Mail className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>Gmail accounts</span>
                  </span>

                  <button
                    type="button"
                    disabled={switching}
                    onClick={async () => {
                      await addGmailProfile();
                      setOpen(false);
                    }}
                    className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Gmail</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {gmailProfiles.length === 0 ? (
                    <p
                      className="neu-inset px-3 py-2.5 text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      No Gmail accounts connected yet.
                    </p>
                  ) : (
                    gmailProfiles.map((profile) => {
                      const isActive =
                        activeGmail?.account_key === profile.account_key;
                      return (
                        <div
                          key={profile.id || profile.account_key}
                          className="neu-inset flex items-center justify-between gap-2 px-3 py-2"
                          style={{
                            backgroundColor: isActive
                              ? "var(--surface-tertiary)"
                              : "var(--surface-secondary)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={switching}
                            onClick={async () => {
                              await switchProfile("gmail", profile.account_key);
                              setOpen(false);
                            }}
                            className="luna-focus flex min-h-[38px] min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <span
                              className="neu-chip inline-flex h-7 w-7 shrink-0 items-center justify-center text-xs font-bold"
                              style={{
                                backgroundColor: isActive
                                  ? "var(--primary)"
                                  : "var(--surface)",
                                color: isActive ? "#FFFFFF" : "var(--text-primary)",
                              }}
                            >
                              {initialFor(profile.account_key, "G")}
                            </span>
                            <span className="truncate text-xs font-semibold">
                              {profile.account_key}
                            </span>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isActive && (
                              <Check
                                className="h-4 w-4"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                            <button
                              type="button"
                              disabled={switching}
                              aria-label={`Remove ${profile.account_key}`}
                              onClick={() =>
                                setConfirmTarget({
                                  platform: "gmail",
                                  account_key: profile.account_key,
                                  label: profile.account_key,
                                })
                              }
                              className="luna-focus neu-chip tap-target-sm-md inline-flex min-h-[36px] min-w-[36px] items-center justify-center"
                              style={{ color: "var(--text-muted)" }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Telegram Section */}
              <div className="mt-5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <MessageSquare
                      className="h-3.5 w-3.5"
                      style={{ color: "var(--accent)" }}
                    />
                    <span>Telegram accounts</span>
                  </span>
                </div>

                <div className="space-y-2">
                  {telegramProfiles.length === 0 ? (
                    <p
                      className="neu-inset px-3 py-2.5 text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      No Telegram sessions saved.
                    </p>
                  ) : (
                    telegramProfiles.map((profile) => {
                      const isActive =
                        activeTelegram?.account_key === profile.account_key;
                      const label =
                        profile.display_name || profile.account_key;
                      return (
                        <div
                          key={profile.id || profile.account_key}
                          className="neu-inset flex items-center justify-between gap-2 px-3 py-2"
                          style={{
                            backgroundColor: isActive
                              ? "var(--surface-tertiary)"
                              : "var(--surface-secondary)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={switching}
                            onClick={async () => {
                              await switchProfile(
                                "telegram",
                                profile.account_key
                              );
                              setOpen(false);
                            }}
                            className="luna-focus flex min-h-[38px] min-w-0 flex-1 items-center gap-2.5 text-left"
                          >
                            <span
                              className="neu-chip inline-flex h-7 w-7 shrink-0 items-center justify-center text-xs font-bold"
                              style={{
                                backgroundColor: isActive
                                  ? "var(--primary)"
                                  : "var(--surface)",
                                color: isActive ? "#FFFFFF" : "var(--text-primary)",
                              }}
                            >
                              {initialFor(label, "T")}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold">
                                {label}
                              </div>
                              <div
                                className="font-mono-code truncate text-[10px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                ID: {profile.account_key}
                              </div>
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isActive && (
                              <Check
                                className="h-4 w-4"
                                style={{ color: "var(--accent)" }}
                              />
                            )}
                            <button
                              type="button"
                              disabled={switching}
                              aria-label={`Remove ${label}`}
                              onClick={() =>
                                setConfirmTarget({
                                  platform: "telegram",
                                  account_key: profile.account_key,
                                  label: `${label} (${profile.account_key})`,
                                })
                              }
                              className="luna-focus neu-chip tap-target-sm-md inline-flex min-h-[36px] min-w-[36px] items-center justify-center"
                              style={{ color: "var(--text-muted)" }}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                <p
                  className="font-mono-code px-1 text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  New Telegram login: run python -m app.connectors.telegram_client
                </p>
              </div>
            </motion.section>
          </div>
        )}
      </AnimatePresence>

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        busy={switching}
        title={`Remove ${confirmTarget?.label || "profile"}?`}
        message={`Removing "${confirmTarget?.label}" deletes its saved profile and its local ${
          confirmTarget?.platform === "gmail" ? "OAuth token" : "Telegram session"
        } file. You will need to re-authenticate to use this account again.`}
        confirmLabel="Remove profile"
        onCancel={() => setConfirmTarget(null)}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
}

