import { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, X } from "lucide-react";
import { useOverlayEffects } from "./OverlayModal.jsx";

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  busy = false,
  onConfirm,
  onCancel,
}) {
  const panelRef = useRef(null);
  const cancelBtnRef = useRef(null);

  useOverlayEffects({
    open,
    onClose: () => {
      if (!busy) onCancel?.();
    },
    containerRef: panelRef,
    initialFocusRef: cancelBtnRef,
  });

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => {
              if (!busy) onCancel?.();
            }}
            className="fixed inset-0"
            style={{ backgroundColor: "var(--scrim)" }}
          />

          <motion.div
            ref={panelRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="luna-confirm-title"
            aria-describedby="luna-confirm-desc"
            tabIndex={-1}
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated relative z-10 w-full rounded-t-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span
                  className="neu-chip inline-flex h-9 w-9 shrink-0 items-center justify-center"
                  style={{
                    backgroundColor: "var(--surface-tertiary)",
                    color: "var(--accent)",
                  }}
                >
                  <AlertTriangle className="h-4 w-4" />
                </span>
                <h3 id="luna-confirm-title" className="text-base font-bold">
                  {title}
                </h3>
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={onCancel}
                aria-label="Close confirmation"
                className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-2"
                style={{
                  backgroundColor: "var(--surface-secondary)",
                  color: "var(--text-secondary)",
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p
              id="luna-confirm-desc"
              className="mt-3 text-sm leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {message}
            </p>

            <div className="mt-5 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
              <button
                ref={cancelBtnRef}
                type="button"
                disabled={busy}
                onClick={onCancel}
                className="luna-focus neu-button tap-target luna-btn luna-btn-secondary w-full sm:w-auto"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onConfirm}
                className="luna-focus neu-button tap-target luna-btn luna-btn-primary w-full sm:w-auto disabled:opacity-50"
              >
                {busy ? "Working..." : confirmLabel}
              </button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
