export const CATEGORIES = [
  {
    key: "IMPORTANT",
    label: "Important",
    badgeClass: "luna-badge-primary",
  },
  {
    key: "COMMERCIAL",
    label: "Commercial",
    badgeClass: "luna-badge-secondary",
  },
  {
    key: "NEWSLETTERS",
    label: "Newsletters",
    badgeClass: "luna-badge-muted",
  },
  {
    key: "PERSONAL",
    label: "Personal",
    badgeClass: "luna-badge-primary",
  },
  {
    key: "TRANSACTIONS",
    label: "Transactions",
    badgeClass: "luna-badge-secondary",
  },
  {
    key: "LOW_PRIORITY",
    label: "Low Priority",
    badgeClass: "luna-badge-muted",
  },
  {
    key: "SPAM_SUSPICIOUS",
    label: "Spam & Suspicious",
    badgeClass: "luna-badge-secondary",
  },
];

export function getCategoryMeta(categoryKey) {
  return (
    CATEGORIES.find((item) => item.key === categoryKey) || {
      key: categoryKey || "UNKNOWN",
      label: categoryKey || "Unknown",
      badgeClass: "luna-badge-muted",
    }
  );
}

export function formatShortDate(iso) {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
