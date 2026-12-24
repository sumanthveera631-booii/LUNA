import { motion } from "motion/react";
import { Mail, Send } from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";

const PLATFORMS = [
  { key: "gmail", label: "Gmail", icon: Mail },
  { key: "telegram", label: "Telegram", icon: Send },
];

export function PlatformToggle() {
  const { activePlatform, setActivePlatform } = useProfiles();

  return (
    <div
      role="group"
      aria-label="Workspace platform switcher"
      className="neu-inset inline-flex items-center gap-1 rounded-full p-1"
      style={{ backgroundColor: "var(--surface-secondary)" }}
    >
      {PLATFORMS.map((item) => {
        const Icon = item.icon;
        const active = activePlatform === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => setActivePlatform(item.key)}
            aria-label={`Switch to ${item.label} workspace`}
            aria-pressed={active}
            className="luna-focus relative inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors"
            style={{
              color: active ? "#FFFFFF" : "var(--text-secondary)",
            }}
          >
            {active && (
              <motion.span
                layoutId="luna-platform-pill"
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
                className="neu-button absolute inset-0 rounded-full"
                style={{ backgroundColor: "var(--primary)" }}
              />
            )}
            <Icon className="relative z-10 h-3.5 w-3.5" />
            <span className="relative z-10 hidden sm:inline">
              {item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
