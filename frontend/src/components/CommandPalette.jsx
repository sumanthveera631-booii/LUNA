import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowRight,
  Check,
  Mail,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  SunMoon,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { useTheme } from "../context/ThemeContext.jsx";
import { CATEGORIES, SMART_GROUPS } from "../lib/categories.js";
import { useOverlayEffects } from "./ui/OverlayModal.jsx";

function fuzzyMatchScore(haystack, needle) {
  const h = haystack.toLowerCase();
  const n = needle.trim().toLowerCase();
  if (!n) return 1;
  const idx = h.indexOf(n);
  if (idx !== -1) return 100 - idx;

  let hi = 0;
  let score = 0;
  for (let ni = 0; ni < n.length; ni += 1) {
    const found = h.indexOf(n[ni], hi);
    if (found === -1) return 0;
    score += found === hi ? 3 : 1;
    hi = found + 1;
  }
  return score;
}

export function CommandPalette({ open, onClose, onOpenChat }) {
  const navigate = useNavigate();
  const {
    activePlatform,
    setActivePlatform,
    gmailProfiles,
    telegramProfiles,
    activeGmail,
    activeTelegram,
    activeAccountKey,
    switchProfile,
  } = useProfiles();
  const { refreshStats, loadTelegramEntities } = useLunaData();
  const { toggleTheme, theme } = useTheme();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const sheetRef = useRef(null);
  const inputRef = useRef(null);

  useOverlayEffects({
    open,
    onClose,
    containerRef: sheetRef,
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [open]);

  const actions = useMemo(() => {
    const list = [
      {
        id: "plat-gmail",
        group: "Platform",
        label: "Switch workspace to Gmail",
        keywords: "gmail email platform",
        icon: Mail,
        active: activePlatform === "gmail",
        run: () => {
          setActivePlatform("gmail");
          navigate("/inbox");
        },
      },
      {
        id: "plat-telegram",
        group: "Platform",
        label: "Switch workspace to Telegram",
        keywords: "telegram chats bots platform",
        icon: Send,
        active: activePlatform === "telegram",
        run: () => {
          setActivePlatform("telegram");
          navigate("/telegram");
        },
      },
    ];

    for (const p of gmailProfiles) {
      list.push({
        id: `prof-gmail-${p.account_key}`,
        group: "Gmail Profiles",
        label: `Gmail: ${p.account_key}`,
        keywords: `gmail profile account ${p.account_key}`,
        icon: Mail,
        active:
          activePlatform === "gmail" &&
          activeGmail?.account_key === p.account_key,
        run: async () => {
          setActivePlatform("gmail");
          await switchProfile("gmail", p.account_key);
        },
      });
    }

    for (const p of telegramProfiles) {
      const label = p.display_name || p.account_key;
      list.push({
        id: `prof-tg-${p.account_key}`,
        group: "Telegram Profiles",
        label: `Telegram: ${label}`,
        keywords: `telegram profile account ${label} ${p.account_key}`,
        icon: Send,
        active:
          activePlatform === "telegram" &&
          activeTelegram?.account_key === p.account_key,
        run: async () => {
          setActivePlatform("telegram");
          await switchProfile("telegram", p.account_key);
        },
      });
    }

    list.push(
      {
        id: "nav-overview",
        group: "Navigate",
        label: "Overview",
        keywords: "dashboard metrics stats home",
        icon: ArrowRight,
        run: () => navigate("/"),
      },
      {
        id: "nav-all-mail",
        group: "Gmail Categories",
        label: "All Mail",
        keywords: "gmail inbox all mail",
        icon: Mail,
        run: () => {
          setActivePlatform("gmail");
          navigate("/inbox");
        },
      }
    );

    for (const cat of CATEGORIES) {
      list.push({
        id: `cat-${cat.key}`,
        group: "Gmail Categories",
        label: `Gmail: ${cat.label}`,
        keywords: `gmail category ${cat.label} ${cat.key}`,
        icon: Mail,
        run: () => {
          setActivePlatform("gmail");
          navigate(`/inbox?category=${cat.key}`);
        },
      });
    }

    list.push({
      id: "nav-tg-control",
      group: "Telegram Groups",
      label: "Telegram Control Center",
      keywords: "telegram groups bots channels entities",
      icon: Send,
      run: () => {
        setActivePlatform("telegram");
        navigate("/telegram");
      },
    });

    for (const grp of SMART_GROUPS) {
      list.push({
        id: `grp-${grp.key}`,
        group: "Telegram Groups",
        label: `Telegram: ${grp.label}`,
        keywords: `telegram smart group ${grp.label} ${grp.key}`,
        icon: Send,
        run: () => {
          setActivePlatform("telegram");
          navigate(`/telegram?group=${grp.key}`);
        },
      });
    }

    list.push(
      {
        id: "nav-cleanup",
        group: "Navigate",
        label: activePlatform === "gmail" ? "90-Day Cleanup" : "Approval Queue",
        keywords: "cleanup trash approvals queue",
        icon: ArrowRight,
        run: () => navigate("/cleanup"),
      },
      {
        id: "nav-audit",
        group: "Navigate",
        label: "Audit Log",
        keywords: "audit logs history realtime",
        icon: ArrowRight,
        run: () => navigate("/audit"),
      },
      {
        id: "nav-settings",
        group: "Navigate",
        label: "Settings",
        keywords: "settings cleanup policy scheduler",
        icon: ArrowRight,
        run: () => navigate("/settings"),
      },
      {
        id: "act-chat",
        group: "Actions",
        label: "Open Ask LUNA Chat",
        keywords: "chat assistant gemini groq ai ask",
        icon: MessageCircle,
        run: () => onOpenChat?.(),
      },
      {
        id: "act-theme",
        group: "Actions",
        label: `Switch to ${theme === "dark" ? "light" : "dark"} theme`,
        keywords: "theme dark light oled appearance",
        icon: SunMoon,
        run: (evt) => toggleTheme(evt),
      },
      {
        id: "act-sync",
        group: "Actions",
        label: "Refresh active workspace data",
        keywords: "sync refresh reload stats entities",
        icon: RefreshCw,
        run: async () => {
          await refreshStats({
            platform: activePlatform,
            accountKey: activeAccountKey,
            silent: false,
          });
          if (activePlatform === "telegram" && activeAccountKey) {
            await loadTelegramEntities({
              accountKey: activeAccountKey,
              force: true,
            });
          }
        },
      }
    );

    return list;
  }, [
    activeAccountKey,
    activeGmail,
    activePlatform,
    activeTelegram,
    gmailProfiles,
    loadTelegramEntities,
    navigate,
    onOpenChat,
    refreshStats,
    setActivePlatform,
    switchProfile,
    telegramProfiles,
    theme,
    toggleTheme,
  ]);

  const filtered = useMemo(() => {
    if (!query.trim()) return actions;
    return actions
      .map((item) => ({
        item,
        score: fuzzyMatchScore(`${item.label} ${item.keywords}`, query),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const executeItem = async (item, evt) => {
    onClose?.();
    await item.run(evt);
  };

  const handleInputKeyDown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
    } else if (e.key === "Enter" && filtered[activeIndex]) {
      e.preventDefault();
      executeItem(filtered[activeIndex], e);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[65] flex items-end justify-center sm:items-start sm:p-4 sm:pt-[12vh]">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0"
            style={{ backgroundColor: "var(--scrim)" }}
          />

          <motion.section
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            tabIndex={-1}
            initial={{ opacity: 0, y: 20, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated relative z-10 flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-3xl pb-[env(safe-area-inset-bottom)] sm:max-h-[70dvh] sm:max-w-xl sm:rounded-2xl sm:pb-0"
          >
            {/* Search Input Header */}
            <div className="flex items-center gap-2.5 p-3.5 sm:p-4">
              <Search
                className="h-4 w-4 shrink-0"
                style={{ color: "var(--accent)" }}
              />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Search pages, categories, profiles, or actions..."
                aria-label="Command palette search"
                className="luna-focus w-full bg-transparent py-1 text-base font-medium outline-none sm:text-sm"
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close command palette"
                className="luna-focus neu-button tap-target inline-flex shrink-0 items-center justify-center rounded-full p-2"
                style={{
                  backgroundColor: "var(--surface-secondary)",
                  color: "var(--text-secondary)",
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Results */}
            <div className="flex-1 space-y-1 overflow-y-auto px-3 pb-3">
              {filtered.length === 0 ? (
                <div
                  className="px-4 py-8 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  No matching commands.
                </div>
              ) : (
                filtered.map((item, idx) => {
                  const Icon = item.icon;
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={(e) => executeItem(item, e)}
                      className={`luna-focus luna-row tap-target flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left ${
                        selected ? "luna-row-selected" : ""
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon
                          className="h-4 w-4 shrink-0"
                          style={{
                            color: selected
                              ? "var(--accent)"
                              : "var(--text-muted)",
                          }}
                        />
                        <span className="truncate text-xs font-semibold">
                          {item.label}
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-2">
                        {item.active && (
                          <Check
                            className="h-3.5 w-3.5"
                            style={{ color: "var(--accent)" }}
                          />
                        )}
                        <span
                          className="font-mono-code text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {item.group}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            {/* Keyboard Footer */}
            <div
              className="hidden items-center justify-between px-4 py-2.5 text-[11px] sm:flex"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-muted)",
              }}
            >
              <span className="flex items-center gap-3">
                <span>
                  <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> navigate
                </span>
                <span>
                  <kbd className="kbd">Enter</kbd> run
                </span>
              </span>
              <span>
                <kbd className="kbd">Esc</kbd> close
              </span>
            </div>
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );
}
