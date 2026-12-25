import { Moon, Sun } from "lucide-react";
import { useTheme } from "../context/ThemeContext.jsx";

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === "dark";

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      aria-pressed={isDark}
      className="luna-focus neu-button tap-target inline-flex items-center justify-center gap-1.5 rounded-full px-3 py-2 text-xs font-semibold md:min-h-[36px] md:min-w-0 md:py-1.5"
      style={{
        backgroundColor: "var(--surface-secondary)",
        color: "var(--text-primary)",
      }}
    >
      {isDark ? (
        <>
          <Sun className="h-4 w-4 md:h-3.5 md:w-3.5" style={{ color: "var(--primary-hover)" }} />
          <span className="hidden sm:inline">Light</span>
        </>
      ) : (
        <>
          <Moon className="h-4 w-4 md:h-3.5 md:w-3.5" style={{ color: "var(--accent)" }} />
          <span className="hidden sm:inline">Dark</span>
        </>
      )}
    </button>
  );
}
