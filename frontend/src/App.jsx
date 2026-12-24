import { useEffect, useMemo, useState } from "react";
import {
  BrowserRouter,
  NavLink,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import {
  Activity,
  Inbox,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Send,
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";
import { PlatformToggle } from "./components/PlatformToggle.jsx";
import { ProfileSwitcher } from "./components/ProfileSwitcher.jsx";
import { ThemeToggle } from "./components/ThemeToggle.jsx";
import { ChatDrawer } from "./components/chat/ChatDrawer.jsx";
import { ProfileProvider, useProfiles } from "./context/ProfileContext.jsx";
import { apiRequest } from "./lib/api.js";
import AuditLog from "./pages/AuditLog.jsx";
import CleanupApprovals from "./pages/CleanupApprovals.jsx";
import InboxExplorer from "./pages/InboxExplorer.jsx";
import Overview from "./pages/Overview.jsx";
import Settings from "./pages/Settings.jsx";
import TelegramControl from "./pages/TelegramControl.jsx";

function ShellLayout() {
  const location = useLocation();
  const { activePlatform } = useProfiles();
  const [collapsed, setCollapsed] = useState(false);
  const [syncState, setSyncState] = useState({
    connected: false,
    label: "Checking",
  });

  const navItems = useMemo(() => {
    if (activePlatform === "telegram") {
      return [
        { path: "/", label: "Overview", icon: LayoutDashboard },
        { path: "/inbox", label: "Inbox", icon: Inbox },
        { path: "/telegram", label: "Telegram Control", icon: Send },
        { path: "/cleanup", label: "Approvals", icon: Trash2 },
        { path: "/audit", label: "Audit Log", icon: ScrollText },
        { path: "/settings", label: "Settings", icon: SettingsIcon },
      ];
    }
    return [
      { path: "/", label: "Overview", icon: LayoutDashboard },
      { path: "/inbox", label: "Inbox", icon: Inbox },
      { path: "/cleanup", label: "Cleanup", icon: Trash2 },
      { path: "/audit", label: "Audit Log", icon: ScrollText },
      { path: "/settings", label: "Settings", icon: SettingsIcon },
    ];
  }, [activePlatform]);

  useEffect(() => {
    let active = true;
    async function checkHealth() {
      try {
        const health = await apiRequest("/health");
        if (!active) return;
        setSyncState({
          connected: Boolean(health?.status === "ok" && health?.db_connected),
          label: health?.db_connected ? "Live Sync" : "DB Offline",
        });
      } catch {
        if (!active) return;
        setSyncState({ connected: false, label: "API Offline" });
      }
    }
    checkHealth();
    const timer = setInterval(checkHealth, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const currentNav =
    navItems.find((item) => item.path === location.pathname) || navItems[0];

  return (
    <div
      className="flex min-h-screen flex-col md:flex-row"
      style={{
        backgroundColor: "var(--background)",
        color: "var(--text-primary)",
      }}
    >
      {/* Desktop Sidebar */}
      <aside
        className={`hidden shrink-0 flex-col justify-between transition-all duration-200 md:flex ${
          collapsed ? "w-18" : "w-60"
        }`}
        style={{
          backgroundColor: "var(--surface)",
          boxShadow: "4px 0 20px var(--shadow)",
        }}
      >
        <div>
          <div className="flex h-16 items-center justify-between px-4">
            {!collapsed && (
              <span className="font-editorial text-xl font-medium tracking-tight">
                LUNA
              </span>
            )}
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="luna-focus neu-button rounded-lg p-1.5"
              style={{ color: "var(--text-secondary)" }}
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
          </div>

          <nav className="space-y-1 p-3" aria-label="Primary Navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  className="luna-focus relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors"
                  style={{
                    color: isActive
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                  }}
                >
                  {isActive && (
                    <motion.span
                      layoutId="luna-active-nav"
                      transition={{
                        type: "spring",
                        stiffness: 380,
                        damping: 32,
                      }}
                      className="neu-inset absolute inset-0 rounded-lg"
                      style={{
                        backgroundColor: "var(--surface-tertiary)",
                      }}
                    />
                  )}
                  <Icon
                    className="relative z-10 h-4 w-4 shrink-0"
                    style={{
                      color: isActive ? "var(--accent)" : "var(--text-muted)",
                    }}
                  />
                  {!collapsed && (
                    <span className="text-highlight relative z-10">
                      {item.label}
                    </span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
        <header
          className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 px-4 backdrop-blur-md sm:px-6"
          style={{
            backgroundColor: "var(--surface)",
            boxShadow: "0 4px 20px var(--shadow)",
          }}
        >
          <div className="flex items-center gap-3">
            <span className="font-editorial text-lg font-medium md:hidden">
              LUNA
            </span>
            <span
              className="hidden text-sm font-medium md:inline"
              style={{ color: "var(--text-secondary)" }}
            >
              {currentNav.label}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <PlatformToggle />
            <ProfileSwitcher />
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code hidden lg:inline-flex">
              <Activity className="h-3 w-3" />
              <span>{syncState.label}</span>
            </span>
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
          <AnimatePresence mode="wait">
            <motion.div
              key={`${activePlatform}:${location.pathname}`}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <Routes location={location}>
                <Route path="/" element={<Overview />} />
                <Route path="/inbox" element={<InboxExplorer />} />
                <Route path="/telegram" element={<TelegramControl />} />
                <Route path="/cleanup" element={<CleanupApprovals />} />
                <Route path="/audit" element={<AuditLog />} />
                <Route path="/settings" element={<Settings />} />
              </Routes>
            </motion.div>
          </AnimatePresence>
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile Navigation"
        className={`fixed right-0 bottom-0 left-0 z-40 grid md:hidden ${
          navItems.length === 6 ? "grid-cols-6" : "grid-cols-5"
        }`}
        style={{
          backgroundColor: "var(--surface)",
          boxShadow: "0 -4px 20px var(--shadow)",
        }}
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = location.pathname === item.path;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              className="luna-focus relative flex flex-col items-center justify-center gap-1 py-2.5 text-[10px]"
              style={{
                color: isActive ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Icon className="h-4 w-4" />
              <span className="max-w-full truncate px-1">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>

      <ChatDrawer />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ProfileProvider>
        <ShellLayout />
      </ProfileProvider>
    </BrowserRouter>
  );
}
