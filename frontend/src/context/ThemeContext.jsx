import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

const STORAGE_KEY = "luna-theme";
const REVEAL_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const REVEAL_DURATION = 750;

const ThemeContext = createContext({
  theme: "dark",
  toggleTheme: () => {},
});

function getInitialTheme() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "dark";
  } catch {
    return "dark";
  }
}

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(getInitialTheme);
  const isTransitioning = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }, [theme]);

  const applyThemeImmediately = useCallback((nextTheme) => {
    document.documentElement.setAttribute("data-theme", nextTheme);
    try {
      localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch {
      // Ignore storage failures.
    }
    setTheme(nextTheme);
  }, []);

  const toggleTheme = useCallback(
    async (event) => {
      if (isTransitioning.current) return;

      const nextTheme = theme === "dark" ? "light" : "dark";
      const prefersReducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;

      if (prefersReducedMotion) {
        applyThemeImmediately(nextTheme);
        return;
      }

      const rect = event?.currentTarget?.getBoundingClientRect?.();
      const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
      const y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
      const endRadius = Math.hypot(
        Math.max(x, window.innerWidth - x),
        Math.max(y, window.innerHeight - y)
      );

      isTransitioning.current = true;

      if (typeof document.startViewTransition === "function") {
        try {
          const transition = document.startViewTransition(() => {
            flushSync(() => {
              applyThemeImmediately(nextTheme);
            });
          });
          await transition.ready;
          const anim = document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x}px ${y}px)`,
                `circle(${endRadius}px at ${x}px ${y}px)`,
              ],
            },
            {
              duration: REVEAL_DURATION,
              easing: REVEAL_EASING,
              pseudoElement: "::view-transition-new(root)",
            }
          );
          await anim.finished;
        } catch {
          applyThemeImmediately(nextTheme);
        } finally {
          isTransitioning.current = false;
        }
        return;
      }

      // Fallback for browsers without View Transitions API
      const overlay = document.createElement("div");
      overlay.style.position = "fixed";
      overlay.style.inset = "0";
      overlay.style.zIndex = "9999";
      overlay.style.pointerEvents = "none";
      overlay.style.backgroundColor =
        nextTheme === "dark" ? "#000000" : "#F2F2F2";
      overlay.style.clipPath = `circle(0px at ${x}px ${y}px)`;
      document.body.appendChild(overlay);

      try {
        const anim = overlay.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${endRadius}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: REVEAL_DURATION,
            easing: REVEAL_EASING,
            fill: "forwards",
          }
        );
        await anim.finished;
        applyThemeImmediately(nextTheme);
      } catch {
        applyThemeImmediately(nextTheme);
      } finally {
        overlay.remove();
        isTransitioning.current = false;
      }
    },
    [theme, applyThemeImmediately]
  );

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
