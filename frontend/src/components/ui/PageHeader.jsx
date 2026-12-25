import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { useLunaData } from "../../context/LunaDataContext.jsx";
import { useProfiles } from "../../context/ProfileContext.jsx";
import { formatRelativeTime } from "../../lib/categories.js";

export function PageHeader({
  title,
  lastRefreshedAt = null,
  primaryAction = null,
  secondaryAction = null,
}) {
  const { activePlatform, activeGmail, activeTelegram } = useProfiles();
  const { healthState } = useLunaData();
  const [, setTick] = useState(0);

  // Re-render once per minute so "Last refreshed" stays fresh without extra network traffic.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60000);
    return () => clearInterval(id);
  }, []);

  const profileLabel =
    activePlatform === "gmail"
      ? activeGmail?.account_key || "No Gmail connected"
      : activeTelegram?.display_name ||
        activeTelegram?.account_key ||
        "No Telegram session";

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-highlight text-xl font-bold tracking-tight sm:text-2xl">
            {title}
          </h2>
          <span className="luna-badge luna-badge-primary">
            {activePlatform === "gmail" ? "Gmail" : "Telegram"}
          </span>
          <Link
            to="/settings"
            className="luna-focus luna-badge luna-badge-muted max-w-[200px] sm:max-w-[260px]"
            title={`${profileLabel} — manage in Settings`}
          >
            <span
              className={`luna-pulse-dot shrink-0 ${
                healthState.connected ? "is-live" : ""
              }`}
            />
            <span className="truncate">{profileLabel}</span>
          </Link>
        </div>

        <p
          className="font-mono-code text-[11px]"
          style={{ color: "var(--text-muted)" }}
        >
          Last refreshed: {formatRelativeTime(lastRefreshedAt)}
        </p>
      </div>

      {(primaryAction || secondaryAction) && (
        <div className="flex flex-wrap items-center gap-2">
          {secondaryAction && (
            <button
              type="button"
              onClick={secondaryAction.onClick}
              disabled={secondaryAction.disabled}
              aria-label={secondaryAction.ariaLabel || secondaryAction.label}
              className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  secondaryAction.spinning ? "animate-spin" : ""
                }`}
              />
              <span>{secondaryAction.label}</span>
            </button>
          )}

          {primaryAction && (
            <button
              type="button"
              onClick={primaryAction.onClick}
              disabled={primaryAction.disabled}
              className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
            >
              {primaryAction.icon}
              <span>{primaryAction.label}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
