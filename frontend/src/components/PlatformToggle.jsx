import { motion } from "motion/react";
import { Mail, Send } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useProfiles } from "../context/ProfileContext.jsx";

const PLATFORMS = [
  { key: "gmail", label: "Gmail", icon: Mail },
  { key: "telegram", label: "Telegram", icon: Send },
];

export function PlatformToggle({ layoutId = "luna-platform-pill", onSwitched }) {
  const { activePlatform, setActivePlatform } = useProfiles();
  const location = useLocation();
  const navigate = useNavigate();

  const handleSelect = (nextPlatform) => {
    if (nextPlatform === activePlatform) return;
    setActivePlatform(nextPlatform);

    // Ensure platform switch always lands on a valid route.
    if (nextPlatform === "gmail" && location.pathname === "/telegram") {
      navigate("/inbox", { replace: true });
    } else if (nextPlatform === "telegram" && location.pathname === "/inbox") {
      navigate("/telegram", { replace: true });
    }
    onSwitched?.(nextPlatform);
  };

  return (
    <div
      role="group"
      aria-label="Workspace platform switcher"
      className="neu-inset grid w-full grid-cols-2 gap-1 p-1"
    >
      {PLATFORMS.map((item) => {
        const Icon = item.icon;
        const active = activePlatform === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => handleSelect(item.key)}
            aria-label={`Switch to ${item.label} workspace`}
            aria-pressed={active}
            className="luna-focus tap-target-sm-md relative flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors"
            style={{
              color: active ? "#FFFFFF" : "var(--text-secondary)",
            }}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
                className="neu-button absolute inset-0 rounded-lg"
                style={{ backgroundColor: "var(--primary)" }}
              />
            )}
            <Icon className="relative z-10 h-3.5 w-3.5 shrink-0" />
            <span className="relative z-10 truncate">{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
