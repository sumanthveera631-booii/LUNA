import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronDown,
  Mail,
  MessageSquare,
  Plus,
  Trash2,
} from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";

function initialFor(value, fallback) {
  const clean = String(value || "").trim();
  return clean ? clean[0].toUpperCase() : fallback;
}

export function ProfileSwitcher() {
  const {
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

  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const onPointerDown = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const gmailLabel = activeGmail?.account_key || "No Gmail";
  const tgLabel =
    activeTelegram?.display_name ||
    activeTelegram?.account_key ||
    "No Telegram";

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Switch Gmail or Telegram profile"
        className="luna-focus neu-button inline-flex items-center gap-2 px-2.5 py-1.5 text-xs font-medium"
        style={{
          backgroundColor: "var(--surface-secondary)",
          color: "var(--text-primary)",
        }}
      >
        <span
          className="neu-chip inline-flex h-5 w-5 items-center justify-center text-[10px] font-semibold"
          style={{
            backgroundColor: "var(--primary)",
            color: "#FFFFFF",
          }}
        >
          {initialFor(activeGmail?.account_key, "G")}
        </span>
        <span className="hidden max-w-[130px] truncate sm:inline">
          {gmailLabel}
        </span>

        <span
          className="neu-chip inline-flex h-5 w-5 items-center justify-center text-[10px] font-semibold"
          style={{
            backgroundColor: "var(--surface-tertiary)",
            color: "var(--accent)",
          }}
        >
          {initialFor(
            activeTelegram?.display_name || activeTelegram?.account_key,
            "T"
          )}
        </span>
        <span className="hidden max-w-[100px] truncate lg:inline">
          {tgLabel}
        </span>

        <ChevronDown
          className={`h-3.5 w-3.5 transition-transform ${
            open ? "rotate-180" : ""
          }`}
          style={{ color: "var(--text-muted)" }}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="luna-card neu-card absolute right-0 z-50 mt-2 w-80 space-y-4 p-4 sm:w-96"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          >
            {error && (
              <div
                className="neu-inset rounded-xl px-3 py-2 text-[11px]"
                style={{
                  backgroundColor: "var(--surface-tertiary)",
                  color: "var(--text-primary)",
                }}
              >
                {error}
              </div>
            )}

            {/* Gmail Section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  <Mail className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                  <span>Gmail Accounts</span>
                </span>
                <button
                  type="button"
                  disabled={switching}
                  onClick={addGmailProfile}
                  className="luna-focus neu-button inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--primary)",
                    color: "#FFFFFF",
                  }}
                >
                  <Plus className="h-3 w-3" />
                  <span>Add Gmail account</span>
                </button>
              </div>

              <div className="space-y-1.5">
                {gmailProfiles.length === 0 ? (
                  <p
                    className="px-2 py-1.5 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    No Gmail accounts connected.
                  </p>
                ) : (
                  gmailProfiles.map((profile) => {
                    const isActive =
                      activeGmail?.account_key === profile.account_key;
                    return (
                      <div
                        key={profile.id || profile.account_key}
                        className="neu-inset flex items-center justify-between gap-2 rounded-xl px-2.5 py-2"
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
                          className="luna-focus flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span
                            className="neu-chip inline-flex h-7 w-7 shrink-0 items-center justify-center text-xs font-semibold"
                            style={{
                              backgroundColor: isActive
                                ? "var(--primary)"
                                : "var(--surface)",
                              color: isActive ? "#FFFFFF" : "var(--text-primary)",
                            }}
                          >
                            {initialFor(profile.account_key, "G")}
                          </span>
                          <span className="text-highlight truncate text-xs font-medium">
                            {profile.account_key}
                          </span>
                        </button>

                        <div className="flex items-center gap-1.5">
                          {isActive && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                          <button
                            type="button"
                            disabled={switching}
                            aria-label={`Remove ${profile.account_key}`}
                            onClick={() =>
                              removeProfile("gmail", profile.account_key)
                            }
                            className="luna-focus neu-chip p-1"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Telegram Section */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  <MessageSquare
                    className="h-3.5 w-3.5"
                    style={{ color: "var(--accent)" }}
                  />
                  <span>Telegram Accounts</span>
                </span>
              </div>

              <div className="space-y-1.5">
                {telegramProfiles.length === 0 ? (
                  <p
                    className="px-2 py-1 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    No Telegram accounts saved.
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
                        className="neu-inset flex items-center justify-between gap-2 rounded-xl px-2.5 py-2"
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
                          className="luna-focus flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span
                            className="neu-chip inline-flex h-7 w-7 shrink-0 items-center justify-center text-xs font-semibold"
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
                            <div className="text-highlight truncate text-xs font-medium">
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

                        <div className="flex items-center gap-1.5">
                          {isActive && (
                            <Check
                              className="h-3.5 w-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                          <button
                            type="button"
                            disabled={switching}
                            aria-label={`Remove ${label}`}
                            onClick={() =>
                              removeProfile("telegram", profile.account_key)
                            }
                            className="luna-focus neu-chip p-1"
                            style={{ color: "var(--text-muted)" }}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <p
                className="font-mono-code px-1 text-[10px]"
                style={{ color: "var(--text-muted)" }}
              >
                New Telegram phone: python -m app.connectors.telegram_client
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
