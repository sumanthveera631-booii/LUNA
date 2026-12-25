import { useEffect, useId, useRef } from "react";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

let openScrollLockCount = 0;

export function useOverlayEffects({ open, onClose, containerRef, initialFocusRef }) {
  const overlayId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialFocusRefLatest = useRef(initialFocusRef);
  initialFocusRefLatest.current = initialFocusRef;

  useEffect(() => {
    if (!open) return undefined;

    const previousActive =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    openScrollLockCount += 1;
    const prevOverflow = document.body.style.overflow;
    if (openScrollLockCount === 1) {
      document.body.style.overflow = "hidden";
    }

    const marker = { __lunaOverlay: overlayId };
    let closedViaPop = false;
    window.history.pushState(marker, "");

    const handlePopState = () => {
      closedViaPop = true;
      onCloseRef.current?.();
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }

      if (event.key === "Tab" && containerRef.current) {
        const focusables = Array.from(
          containerRef.current.querySelectorAll(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);

        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("popstate", handlePopState);
    document.addEventListener("keydown", handleKeyDown, true);

    const focusTimer = setTimeout(() => {
      const targetRef = initialFocusRefLatest.current;
      if (targetRef?.current) {
        targetRef.current.focus();
      } else if (containerRef.current) {
        const first = containerRef.current.querySelector(FOCUSABLE_SELECTOR);
        if (first instanceof HTMLElement) {
          first.focus();
        } else {
          containerRef.current.focus();
        }
      }
    }, 10);

    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("keydown", handleKeyDown, true);

      openScrollLockCount = Math.max(0, openScrollLockCount - 1);
      if (openScrollLockCount === 0) {
        document.body.style.overflow = prevOverflow || "";
      }

      if (
        !closedViaPop &&
        window.history.state &&
        window.history.state.__lunaOverlay === overlayId
      ) {
        window.history.back();
      }

      if (previousActive && document.contains(previousActive)) {
        previousActive.focus();
      }
    };
  }, [open, overlayId, containerRef]);
}
