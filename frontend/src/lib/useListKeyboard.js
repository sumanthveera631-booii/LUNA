import { useEffect, useState } from "react";

function isTypingTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[role="dialog"], [role="alertdialog"]'));
}

export function useListKeyboard({ items, enabled = true, onOpen }) {
  const [focusedIndex, setFocusedIndex] = useState(-1);

  useEffect(() => {
    if (items.length === 0) {
      setFocusedIndex(-1);
    } else if (focusedIndex >= items.length) {
      setFocusedIndex(items.length - 1);
    }
  }, [items.length, focusedIndex]);

  useEffect(() => {
    if (!enabled) return undefined;

    const handleKeyDown = (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (items.length === 0) return;

      const key = event.key.toLowerCase();
      if (key === "j") {
        event.preventDefault();
        setFocusedIndex((prev) =>
          prev < 0 ? 0 : Math.min(items.length - 1, prev + 1)
        );
      } else if (key === "k") {
        event.preventDefault();
        setFocusedIndex((prev) => (prev <= 0 ? 0 : prev - 1));
      } else if (event.key === "Enter" && focusedIndex >= 0 && items[focusedIndex]) {
        // Only intercept Enter when user navigated via J/K and focus is not on a button/link.
        const tag = event.target instanceof HTMLElement ? event.target.tagName : "";
        if (tag === "BUTTON" || tag === "A") return;
        event.preventDefault();
        onOpen?.(items[focusedIndex]);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled, focusedIndex, items, onOpen]);

  return { focusedIndex, setFocusedIndex };
}

export async function copyToClipboard(text, pushNotice) {
  try {
    await navigator.clipboard.writeText(String(text));
    pushNotice?.(`Copied ID ${text}`, "info");
  } catch {
    pushNotice?.("Clipboard copy unavailable in this browser.", "error");
  }
}
