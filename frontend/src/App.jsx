import { useEffect, useState } from "react";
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
  Settings as SettingsIcon,
  Trash2,
} from "lucide-react";
import { ThemeToggle } from "./components/ThemeToggle.jsx";
import { ChatDrawer } from "./components/chat/ChatDrawer.jsx";
import { apiRequest } from "./lib/api.js";
import AuditLog from "./pages/AuditLog.jsx";
import CleanupApprovals from "./pages/CleanupApprovals.jsx";
import InboxExplorer from "./pages/InboxExplorer.jsx";
import Overview from "./pages/Overview.jsx";
import Settings from "./pages/Settings.jsx";

const NAV_ITEMS = [
  { path: "/", label: "Overview", icon: LayoutDashboard },
  { path: "/inbox", label: "Inbox", icon: Inbox },
  { path: "/cleanup", label: "Cleanup", icon: Trash2 },
  { path: "/audit", label: "Audit Log", icon: ScrollText },
  { path: "/settings", label: "Settings", icon: SettingsIcon },
];

function ShellLayout() {
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [syncState, setSyncState] = useState({
    connected: false,
    label: "Checking",
  });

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
    NAV_ITEMS.find((item) => item.path === location.pathname) || NAV_ITEMS[0];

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
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-xl font-medium tracking-tight">
                  LUNA
                </span>
                <span
                  className="font-mono-code text-[10px] tracking-widest uppercase"
                  style={{ color: "var(--accent)" }}
                >
                  TRIAGE
                </span>
              </div>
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
            {NAV_ITEMS.map((item) => {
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
                    <span className="text-highlight relative z-10">{item.label}</span>
                  )}
                </NavLink>
              );
            })}
          </nav>
        </div>

        {!collapsed && (
          <div
            className="font-mono-code p-4 text-[11px]"
            style={{
              color: "var(--text-muted)",
            }}
          >
            Non-destructive mode · 90d safety
          </div>
        )}
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col pb-20 md:pb-0">
        <header
          className="sticky top-0 z-30 flex h-16 items-center justify-between px-4 backdrop-blur-md sm:px-6"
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

          <div className="flex items-center gap-3">
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
              <Activity className="h-3 w-3" />
              <span>{syncState.label}</span>
            </span>
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
          <AnimatePresence mode="wait">
            <motion.div
              key={location.pathname}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <Routes location={location}>
                <Route path="/" element={<Overview />} />
                <Route path="/inbox" element={<InboxExplorer />} />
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
        className="fixed right-0 bottom-0 left-0 z-40 grid grid-cols-5 md:hidden"
        style={{
          backgroundColor: "var(--surface)",
          boxShadow: "0 -4px 20px var(--shadow)",
        }}
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = location.pathname === item.path;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              className="luna-focus relative flex flex-col items-center justify-center gap-1 py-2.5 text-[11px]"
              style={{
                color: isActive ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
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
      <ShellLayout />
    </BrowserRouter>
  );
}
