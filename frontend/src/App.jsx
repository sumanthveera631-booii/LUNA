import { Suspense, lazy, useEffect, useState } from "react";
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { MotionConfig } from "motion/react";
import { Menu, Search } from "lucide-react";
import { CommandPalette } from "./components/CommandPalette.jsx";
import { ErrorBoundary } from "./components/ErrorBoundary.jsx";
import { Sidebar } from "./components/Sidebar.jsx";
import { ThemeToggle } from "./components/ThemeToggle.jsx";
import { UndoToast } from "./components/UndoToast.jsx";
import { LunaDataProvider, useLunaData } from "./context/LunaDataContext.jsx";
import { ProfileProvider, useProfiles } from "./context/ProfileContext.jsx";
import { getCategoryMeta } from "./lib/categories.js";

const Overview = lazy(() => import("./pages/Overview.jsx"));
const InboxExplorer = lazy(() => import("./pages/InboxExplorer.jsx"));
const TelegramControl = lazy(() => import("./pages/TelegramControl.jsx"));
const CleanupApprovals = lazy(() => import("./pages/CleanupApprovals.jsx"));
const Settings = lazy(() => import("./pages/Settings.jsx"));
const ChatDrawer = lazy(() =>
  import("./components/chat/ChatDrawer.jsx").then((m) => ({
    default: m.ChatDrawer,
  }))
);

function PageFallback() {
  return (
    <div className="space-y-4">
      <div className="luna-skeleton h-14 w-full" />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <div className="luna-skeleton h-28" />
        <div className="luna-skeleton h-28" />
        <div className="luna-skeleton h-28" />
        <div className="luna-skeleton h-28" />
      </div>
      <div className="luna-skeleton h-48 w-full" />
    </div>
  );
}

function usePageTitle() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const category = params.get("category");
  const type = params.get("type");

  if (location.pathname === "/inbox") {
    return category ? getCategoryMeta(category).label : "All mail";
  }
  if (location.pathname === "/telegram") {
    return type ? `${type}s` : "Chats";
  }
  if (location.pathname === "/cleanup") return "Cleanup";
  if (location.pathname === "/settings") {
    return params.get("tab") === "audit" ? "Settings · Audit Log" : "Settings";
  }
  return "Overview";
}

function ShellLayout() {
  const location = useLocation();
  const { activePlatform, activeGmail, activeTelegram } = useProfiles();
  const { healthState } = useLunaData();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);

  const pageTitle = usePageTitle();
  const activeProfileLabel =
    activePlatform === "gmail"
      ? activeGmail?.account_key || "No Gmail"
      : activeTelegram?.display_name ||
        activeTelegram?.account_key ||
        "No Telegram";

  // Global Ctrl+K / Cmd+K shortcut
  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      className="flex min-h-[100dvh] w-full flex-col md:flex-row"
      style={{
        backgroundColor: "var(--background)",
        color: "var(--text-primary)",
      }}
    >
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileDrawerOpen}
        onCloseMobile={() => setMobileDrawerOpen(false)}
        onOpenPalette={() => setPaletteOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Sticky Top Bar */}
        <header
          className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 px-3 pt-[env(safe-area-inset-top)] sm:h-16 sm:px-6"
          style={{
            backgroundColor: "var(--surface)",
            boxShadow: "0 2px 14px var(--shadow)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="luna-focus neu-button tap-target inline-flex shrink-0 items-center justify-center rounded-xl md:hidden"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-primary)",
              }}
            >
              <Menu className="h-5 w-5" />
            </button>

            <h1 className="truncate text-sm font-bold sm:text-base">
              {pageTitle}
            </h1>

            <Link
              to="/settings"
              className="luna-focus luna-badge luna-badge-muted hidden max-w-[200px] items-center gap-1.5 sm:inline-flex"
              title={`${activeProfileLabel} — manage accounts in Settings`}
            >
              <span
                className={`luna-pulse-dot shrink-0 ${
                  healthState.connected ? "is-live" : ""
                }`}
              />
              <span className="truncate">{activeProfileLabel}</span>
            </Link>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open search and command palette"
              className="luna-focus neu-button tap-target inline-flex items-center justify-center gap-2 rounded-full px-2.5 py-2 text-xs font-medium md:min-h-[36px] md:min-w-0 md:px-3 md:py-1.5"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-secondary)",
              }}
            >
              <Search className="h-4 w-4 md:h-3.5 md:w-3.5" />
              <span className="hidden md:inline">Search</span>
              <kbd className="kbd hidden lg:inline-flex">Ctrl K</kbd>
            </button>
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-3 py-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-6">
          <ErrorBoundary>
            <Suspense fallback={<PageFallback />}>
              <Routes location={location}>
                <Route path="/" element={<Overview />} />
                <Route
                  path="/inbox"
                  element={
                    activePlatform === "telegram" ? (
                      <Navigate to="/telegram" replace />
                    ) : (
                      <InboxExplorer />
                    )
                  }
                />
                <Route
                  path="/telegram"
                  element={
                    activePlatform === "gmail" ? (
                      <Navigate to="/inbox" replace />
                    ) : (
                      <TelegramControl />
                    )
                  }
                />
                <Route path="/cleanup" element={<CleanupApprovals />} />
                <Route
                  path="/audit"
                  element={<Navigate to="/settings?tab=audit" replace />}
                />
                <Route path="/settings" element={<Settings />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onOpenChat={() => setChatOpen(true)}
      />

      <Suspense fallback={null}>
        <ChatDrawer externalOpen={chatOpen} onExternalOpenChange={setChatOpen} />
      </Suspense>

      <UndoToast />
    </div>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <ProfileProvider>
          <LunaDataProvider>
            <ShellLayout />
          </LunaDataProvider>
        </ProfileProvider>
      </BrowserRouter>
    </MotionConfig>
  );
}
