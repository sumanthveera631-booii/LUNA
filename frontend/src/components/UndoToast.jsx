import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, CheckCircle2, RotateCcw, X } from "lucide-react";
import { useLunaData } from "../context/LunaDataContext.jsx";

export function UndoToast() {
  const { pendingActions, undoPendingAction, notices, dismissNotice, bulkBarVisible } =
    useLunaData();

  if (pendingActions.length === 0 && notices.length === 0) {
    return null;
  }

  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed right-3 left-3 z-[55] flex flex-col items-center gap-2 pb-[env(safe-area-inset-bottom)] transition-all ${
        bulkBarVisible ? "bottom-24 sm:bottom-24" : "bottom-4 sm:bottom-5"
      }`}
    >
      <AnimatePresence>
        {pendingActions.map((act) => (
          <motion.div
            key={act.id}
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated pointer-events-auto relative flex w-full max-w-md items-center justify-between gap-3 overflow-hidden px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold">{act.label}</p>
              <p className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
                Sending in 5s unless undone
              </p>
            </div>

            <button
              type="button"
              onClick={() => undoPendingAction(act.id)}
              className="luna-focus neu-button tap-target inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
              style={{
                backgroundColor: "var(--primary)",
                color: "#FFFFFF",
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Undo</span>
            </button>

            <motion.span
              aria-hidden="true"
              initial={{ scaleX: 1 }}
              animate={{ scaleX: 0 }}
              transition={{ duration: act.durationMs / 1000, ease: "linear" }}
              style={{
                backgroundColor: "var(--accent)",
                transformOrigin: "left center",
              }}
              className="absolute right-0 bottom-0 left-0 h-0.5"
            />
          </motion.div>
        ))}

        {notices.map((notice) => (
          <motion.div
            key={notice.id}
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 px-4 py-2.5 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2">
              {notice.tone === "error" ? (
                <AlertCircle className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              )}
              <span className="truncate font-medium">{notice.text}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismissNotice(notice.id)}
              className="luna-focus tap-target inline-flex items-center justify-center rounded-lg p-1.5"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
