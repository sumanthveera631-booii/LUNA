import { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  CheckCircle2,
  LayoutDashboard,
  Mail,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings as SettingsIcon,
  Trash2,
  X,
} from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { PlatformToggle } from "./PlatformToggle.jsx";
import { useOverlayEffects } from "./ui/OverlayModal.jsx";

function formatCount(value, isLoading) {
  if (isLoading && value == null) return "—";
  if (value == null) return "—";
  return String(value);
}

function SidebarNavContent({
  collapsed,
  layoutPrefix,
  onNavigate,
  onOpenPalette,
  onToggleCollapse,
  showCloseButton = false,
  onCloseMobile,
}) {
  const location = useLocation();
  const { activePlatform, activeAccountKey } = useProfiles();
  const { currentScope } = useLunaData();

  const stats = currentScope.stats;
  const statsLoading = currentScope.statsLoading;
  const tgEntities = currentScope.telegramEntities;
  const tgLoading = currentScope.telegramLoading;

  const isGmail = activePlatform === "gmail";
  const allMailCount = activeAccountKey
    ? formatCount(stats?.total_messages, statsLoading)
    : "—";
  const cleanupCount = activeAccountKey
    ? formatCount(stats?.pending_deletions, statsLoading)
    : "—";
  const chatsCount = activeAccountKey
    ? tgEntities
      ? String(tgEntities.total ?? 0)
      : tgLoading
        ? "—"
        : formatCount(stats?.telegram_stats?.total, statsLoading)
    : "—";
  const approvalCount = activeAccountKey
    ? formatCount(currentScope.telegramApprovalCount, statsLoading)
    : "—";

  const renderItem = ({ to, label, icon: Icon, count, active }) => (
    <NavLink
      key={to}
      to={to}
      onClick={onNavigate}
      title={collapsed ? label : undefined}
      className="luna-focus relative flex min-h-[40px] items-center justify-between gap-2.5 rounded-xl px-2.5 py-2 text-xs font-semibold transition-colors"
      style={{
        color: active ? "var(--text-primary)" : "var(--text-secondary)",
      }}
    >
      {active && (
        <motion.span
          layoutId={`luna-nav-${layoutPrefix}`}
          transition={{ type: "spring", stiffness: 420, damping: 32 }}
          className="neu-inset absolute inset-0 rounded-xl"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        />
      )}
      <span className="relative z-10 flex min-w-0 items-center gap-2.5">
        <Icon
          className="h-4 w-4 shrink-0"
          style={{ color: active ? "var(--accent)" : "var(--text-muted)" }}
        />
        {!collapsed && <span className="truncate">{label}</span>}
      </span>
      {!collapsed && count !== undefined && (
        <span
          className="luna-count relative z-10 shrink-0 text-[11px]"
          style={{ color: active ? "var(--accent)" : "var(--text-muted)" }}
        >
          {count}
        </span>
      )}
    </NavLink>
  );

  return (
    <div className="flex h-full flex-col justify-between overflow-y-auto p-3">
      <div className="space-y-3">
        {/* Top Masthead */}
        <div className="flex items-center justify-between gap-2 px-1">
          {!collapsed && (
            <div className="flex items-center gap-2">
              <span className="luna-heading text-base tracking-tight">LUNA</span>
              <span className="luna-badge luna-badge-primary">
                {isGmail ? "Gmail" : "Telegram"}
              </span>
            </div>
          )}

          {showCloseButton ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-2"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-secondary)",
              }}
            >
              <X className="h-4 w-4" />
            </button>
          ) : (
            onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                className="luna-focus neu-button hidden h-8 w-8 items-center justify-center rounded-lg lg:inline-flex"
                style={{
                  backgroundColor: "var(--surface-secondary)",
                  color: "var(--text-secondary)",
                }}
              >
                {collapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
            )
          )}
        </div>

        {/* Platform Switch & Command Palette Trigger */}
        {!collapsed ? (
          <div className="space-y-2">
            <PlatformToggle
              layoutId={`platform-pill-${layoutPrefix}`}
              onSwitched={onNavigate}
            />
            <button
              type="button"
              onClick={() => {
                onNavigate?.();
                onOpenPalette?.();
              }}
              className="luna-focus neu-inset tap-target-sm-md flex w-full items-center justify-between gap-2 px-3 py-2 text-xs"
              style={{ color: "var(--text-muted)" }}
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5" />
                <span>Search or jump...</span>
              </span>
              <kbd className="kbd hidden sm:inline-flex">Ctrl K</kbd>
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onOpenPalette}
              aria-label="Open command palette"
              title="Command palette (Ctrl+K)"
              className="luna-focus neu-button flex h-9 w-9 items-center justify-center rounded-xl"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--text-secondary)",
              }}
            >
              <Search className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Platform-Scoped Menu Swap */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.nav
            key={activePlatform}
            aria-label="Sidebar navigation"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18 }}
            className="space-y-1.5 pt-1"
          >
            {isGmail ? (
              <>
                {renderItem({
                  to: "/",
                  label: "Overview",
                  icon: LayoutDashboard,
                  active: location.pathname === "/",
                })}
                {renderItem({
                  to: "/inbox",
                  label: "All mail",
                  icon: Mail,
                  count: allMailCount,
                  active: location.pathname === "/inbox",
                })}
                {renderItem({
                  to: "/cleanup",
                  label: "Cleanup",
                  icon: Trash2,
                  count: cleanupCount,
                  active: location.pathname === "/cleanup",
                })}
                {renderItem({
                  to: "/settings",
                  label: "Settings",
                  icon: SettingsIcon,
                  active: location.pathname === "/settings",
                })}
              </>
            ) : (
              <>
                {renderItem({
                  to: "/",
                  label: "Overview",
                  icon: LayoutDashboard,
                  active: location.pathname === "/",
                })}
                {renderItem({
                  to: "/telegram",
                  label: "Chats",
                  icon: MessageSquare,
                  count: chatsCount,
                  active: location.pathname === "/telegram",
                })}
                {renderItem({
                  to: "/cleanup",
                  label: "Cleanup",
                  icon: CheckCircle2,
                  count: approvalCount,
                  active: location.pathname === "/cleanup",
                })}
                {renderItem({
                  to: "/settings",
                  label: "Settings",
                  icon: SettingsIcon,
                  active: location.pathname === "/settings",
                })}
              </>
            )}
          </motion.nav>
        </AnimatePresence>
      </div>
    </div>
  );
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onOpenPalette,
}) {
  const drawerRef = useRef(null);

  useOverlayEffects({
    open: mobileOpen,
    onClose: onCloseMobile,
    containerRef: drawerRef,
  });

  return (
    <>
      {/* Tablet Icon Rail (768-1023px) & Desktop Sidebar (>=1024px) */}
      <aside
        className={`sticky top-0 hidden h-[100dvh] shrink-0 md:flex md:w-[72px] ${
          collapsed ? "lg:w-[72px]" : "lg:w-[264px]"
        }`}
        style={{
          backgroundColor: "var(--surface)",
          boxShadow: "2px 0 18px var(--shadow)",
        }}
      >
        <div className="w-full lg:hidden">
          <SidebarNavContent
            collapsed
            layoutPrefix="rail"
            onOpenPalette={onOpenPalette}
          />
        </div>
        <div className="hidden w-full lg:block">
          <SidebarNavContent
            collapsed={collapsed}
            layoutPrefix="desktop"
            onOpenPalette={onOpenPalette}
            onToggleCollapse={onToggleCollapse}
          />
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer (<768px) */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={onCloseMobile}
              className="fixed inset-0"
              style={{ backgroundColor: "var(--scrim)" }}
            />
            <motion.aside
              ref={drawerRef}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation drawer"
              tabIndex={-1}
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              className="relative z-10 h-[100dvh] w-[min(86vw,310px)] pb-[env(safe-area-inset-bottom)]"
              style={{
                backgroundColor: "var(--surface)",
                boxShadow: "8px 0 28px var(--shadow)",
              }}
            >
              <SidebarNavContent
                collapsed={false}
                layoutPrefix="drawer"
                onNavigate={onCloseMobile}
                onOpenPalette={onOpenPalette}
                showCloseButton
                onCloseMobile={onCloseMobile}
              />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
