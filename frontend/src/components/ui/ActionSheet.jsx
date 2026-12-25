import { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useOverlayEffects } from "./OverlayModal.jsx";

export function ActionSheet({ open, title, subtitle, actions = [], onClose }) {
  const sheetRef = useRef(null);

  useOverlayEffects({
    open,
    onClose,
    containerRef: sheetRef,
  });

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[65] flex items-end justify-center md:hidden">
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
            aria-label={title || "Row actions"}
            tabIndex={-1}
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 420, damping: 34 }}
            className="luna-surface-elevated relative z-10 w-full rounded-t-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
          >
            <div className="flex items-start justify-between gap-3 pb-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold">{title}</h3>
                {subtitle && (
                  <p
                    className="mt-0.5 truncate text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {subtitle}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close actions"
                className="luna-focus neu-button tap-target inline-flex shrink-0 items-center justify-center rounded-full p-2"
                style={{
                  backgroundColor: "var(--surface-secondary)",
                  color: "var(--text-secondary)",
                }}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              {actions.map((act) => {
                const Icon = act.icon;
                const inner = (
                  <>
                    {Icon && (
                      <Icon
                        className="h-4 w-4 shrink-0"
                        style={{
                          color: act.accent ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      />
                    )}
                    <span className="text-sm font-semibold">{act.label}</span>
                  </>
                );

                if (act.href) {
                  return (
                    <a
                      key={act.key}
                      href={act.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={onClose}
                      className="luna-focus luna-row tap-target flex w-full items-center gap-3 px-3.5 py-3"
                      style={{ backgroundColor: "var(--surface-secondary)" }}
                    >
                      {inner}
                    </a>
                  );
                }

                return (
                  <button
                    key={act.key}
                    type="button"
                    disabled={act.disabled}
                    onClick={() => {
                      onClose?.();
                      act.onClick?.();
                    }}
                    className="luna-focus luna-row tap-target flex w-full items-center gap-3 px-3.5 py-3 text-left disabled:opacity-50"
                    style={{ backgroundColor: "var(--surface-secondary)" }}
                  >
                    {inner}
                  </button>
                );
              })}
            </div>
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );
}
