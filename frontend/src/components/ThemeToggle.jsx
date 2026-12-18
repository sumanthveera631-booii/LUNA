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
      className="luna-focus neu-button inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium transition-colors"
      style={{
        backgroundColor: "var(--surface-secondary)",
        color: "var(--text-primary)",
      }}
    >
      {isDark ? (
        <>
          <Sun className="h-3.5 w-3.5" style={{ color: "var(--primary-hover)" }} />
          <span className="hidden sm:inline">Light</span>
        </>
      ) : (
        <>
          <Moon className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
          <span className="hidden sm:inline">Dark</span>
        </>
      )}
    </button>
  );
}
