export const CATEGORIES = [
  {
    key: "IMPORTANT",
    label: "Important",
    badgeClass: "luna-badge-primary",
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
    key: "NEWSLETTERS",
    label: "Newsletters",
    badgeClass: "luna-badge-muted",
  },
  {
    key: "COMMERCIAL",
    label: "Commercial",
    badgeClass: "luna-badge-secondary",
  },
  {
    key: "LOW_PRIORITY",
    label: "Low Priority",
    badgeClass: "luna-badge-muted",
  },
  {
    key: "SPAM_SUSPICIOUS",
    label: "Spam / Suspicious",
    badgeClass: "luna-badge-secondary",
  },
];

export const SMART_GROUPS = [
  { key: "MOVIES_MEDIA", label: "Movies & Media" },
  { key: "BOTS", label: "Bots" },
  { key: "SHOPPING_DEALS", label: "Shopping Deals" },
  { key: "FACTS_LEARNING", label: "Facts & Learning" },
  { key: "TRADING_SPAM", label: "Trading / Spam" },
  { key: "AUTO_ADDED_UNNECESSARY", label: "Auto-Added / Unnecessary" },
  { key: "PERSONAL_OTHER", label: "Contacts / Other" },
];

export const GMAIL_GROUPS = [
  {
    key: "NEEDS_ATTENTION",
    label: "Needs attention",
    categories: ["IMPORTANT", "PERSONAL"],
  },
  {
    key: "RECORDS",
    label: "Records",
    categories: ["TRANSACTIONS"],
  },
  {
    key: "CAN_CLEAN_UP",
    label: "Can clean up",
    categories: ["NEWSLETTERS", "COMMERCIAL", "LOW_PRIORITY", "SPAM_SUSPICIOUS"],
  },
];

export const GMAIL_FOLDERS = [
  { key: "ALL", label: "All mail" },
  { key: "INBOX", label: "Inbox" },
  { key: "SENT", label: "Sent" },
  { key: "SPAM", label: "Spam" },
  { key: "TRASH", label: "Trash" },
];

export const TELEGRAM_TYPES = ["Group", "Channel", "Bot", "Person"];
export const TELEGRAM_SUGGESTIONS = ["Keep", "Review", "Leave"];

export function getGmailGroupForCategory(categoryKey) {
  return (
    GMAIL_GROUPS.find((grp) => grp.categories.includes(categoryKey)) || null
  );
}

export function getSuggestionBadgeClass(suggestion) {
  if (suggestion === "Keep") return "luna-badge-primary";
  if (suggestion === "Leave") return "luna-badge-secondary";
  return "luna-badge-muted";
}

export function getCategoryMeta(categoryKey) {
  return (
    CATEGORIES.find((item) => item.key === categoryKey) || {
      key: categoryKey || "UNKNOWN",
      label: categoryKey || "Unknown",
      badgeClass: "luna-badge-muted",
    }
  );
}

export function getSmartGroupMeta(groupKey) {
  return (
    SMART_GROUPS.find((item) => item.key === groupKey) || {
      key: groupKey || "PERSONAL_OTHER",
      label: groupKey || "Contacts / Other",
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

export function formatRelativeTime(timestampMs) {
  if (!timestampMs) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 10) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatShortDate(new Date(timestampMs).toISOString());
}

export function getTelegramEntityUrl(username) {
  const clean = String(username || "").trim().replace(/^@+/, "");
  return clean ? `https://t.me/${encodeURIComponent(clean)}` : null;
}
