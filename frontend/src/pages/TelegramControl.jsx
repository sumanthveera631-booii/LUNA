import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Bot,
  CheckSquare,
  LogOut,
  RefreshCw,
  Search,
  Square,
  Users,
  X,
} from "lucide-react";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";

const SMART_FILTERS = [
  { key: "ALL", label: "All" },
  { key: "MOVIES_MEDIA", label: "Movies & Media" },
  { key: "BOTS", label: "Bots" },
  { key: "SHOPPING_DEALS", label: "Shopping Deals" },
  { key: "FACTS_LEARNING", label: "Facts & Learning" },
  { key: "TRADING_SPAM", label: "Trading / Spam" },
  { key: "AUTO_ADDED_UNNECESSARY", label: "Auto-Added / Unnecessary" },
  { key: "PERSONAL_OTHER", label: "Contacts / Other" },
];

const SMART_LABELS = Object.fromEntries(
  SMART_FILTERS.map((f) => [f.key, f.label])
);

export default function TelegramControl() {
  const { activeTelegram } = useProfiles();
  const [entities, setEntities] = useState([]);
  const [smartCounts, setSmartCounts] = useState({});
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [loading, setLoading] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  const fetchEntities = useCallback(async () => {
    setLoading(true);
    setError("");
    setConfirmBulk(false);
    try {
      const res = await apiRequest("/api/telegram/entities?limit=150");
      setEntities(res.entities || []);
      setSmartCounts(res.smart_counts || {});
      setSelectedIds([]);
    } catch (err) {
      setError(err.message || "Failed to load Telegram entities.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEntities();
  }, [fetchEntities, activeTelegram?.account_key]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entities.filter((item) => {
      if (filter !== "ALL" && item.smart_category !== filter) return false;
      if (!q) return true;
      return [item.name, item.username, item.last_message, item.entity_type]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [entities, filter, search]);

  const toggleSelect = (id) => {
    setConfirmBulk(false);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectAllUnnecessary = () => {
    setConfirmBulk(false);
    const unnecessaryIds = entities
      .filter((e) => e.is_unnecessary)
      .map((e) => e.id);
    setSelectedIds(unnecessaryIds);
  };

  const executeBulkLeave = async (idsToLeave) => {
    if (!idsToLeave.length) return;
    setLeaving(true);
    setError("");
    setFeedback("");
    try {
      const res = await apiRequest("/api/telegram/bulk-leave", {
        method: "POST",
        body: JSON.stringify({ dialog_ids: idsToLeave }),
      });
      setFeedback(
        `Left ${res.succeeded?.length ?? 0}/${res.total ?? 0} dialogs.${
          res.failed?.length ? ` Failed: ${res.failed.length}` : ""
        }`
      );
      await fetchEntities();
    } catch (err) {
      setError(err.message || "Bulk leave failed.");
    } finally {
      setLeaving(false);
      setConfirmBulk(false);
    }
  };

  const unnecessaryCount = entities.filter((e) => e.is_unnecessary).length;

  return (
    <div className="space-y-5 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            Telegram Control
          </h2>
          {activeTelegram && (
            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
              {activeTelegram.display_name || activeTelegram.account_key}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {unnecessaryCount > 0 && (
            <button
              type="button"
              onClick={selectAllUnnecessary}
              className="luna-focus neu-button inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--accent)",
              }}
            >
              <CheckSquare className="h-3.5 w-3.5" />
              <span>Select All Unnecessary ({unnecessaryCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={fetchEntities}
            disabled={loading}
            className="luna-focus neu-button inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="luna-card neu-card space-y-3 rounded-xl p-4">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search groups, channels, bots, or contacts..."
            className="luna-focus neu-inset w-full rounded-lg py-2 pr-3 pl-9 text-sm placeholder:text-[var(--text-muted)]"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {SMART_FILTERS.map((cat) => {
            const active = filter === cat.key;
            const count =
              cat.key === "ALL" ? entities.length : smartCounts[cat.key] ?? 0;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setFilter(cat.key)}
                className="luna-focus neu-button rounded-full px-3 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active
                    ? "var(--primary)"
                    : "var(--surface-secondary)",
                  color: active ? "#FFFFFF" : "var(--text-secondary)",
                }}
              >
                {cat.label} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div
          className="neu-card rounded-xl px-4 py-3 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          {error}
        </div>
      )}

      {feedback && (
        <div
          className="neu-inset font-mono-code rounded-xl px-4 py-3 text-xs"
          style={{ backgroundColor: "var(--surface-secondary)" }}
        >
          {feedback}
        </div>
      )}

      {/* Entity Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {loading && entities.length === 0 ? (
          <div
            className="luna-card neu-card col-span-full rounded-xl p-8 text-center text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            Loading...
          </div>
        ) : filtered.length === 0 ? (
          <div
            className="luna-card neu-card col-span-full rounded-xl p-8 text-center text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            No Telegram dialogs found.
          </div>
        ) : (
          filtered.map((item) => {
            const isSelected = selectedIds.includes(item.id);
            const isGroupOrBot = item.entity_type !== "private";
            const isLeaveSuggested =
              item.smart_category === "TRADING_SPAM" ||
              item.smart_category === "AUTO_ADDED_UNNECESSARY";

            return (
              <div
                key={item.id}
                className="luna-card neu-card flex flex-col justify-between gap-3 rounded-xl p-4"
                style={{
                  boxShadow: isSelected
                    ? "0 0 0 2px var(--accent), -8px -8px 20px var(--neu-shadow-light), 8px 8px 20px var(--neu-shadow-dark)"
                    : undefined,
                }}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isGroupOrBot && (
                        <button
                          type="button"
                          onClick={() => toggleSelect(item.id)}
                          aria-label={`Select ${item.name}`}
                          className="luna-focus neu-chip inline-flex items-center justify-center p-1"
                          style={{
                            color: isSelected
                              ? "var(--accent)"
                              : "var(--text-muted)",
                          }}
                        >
                          {isSelected ? (
                            <CheckSquare className="h-4 w-4" />
                          ) : (
                            <Square className="h-4 w-4" />
                          )}
                        </button>
                      )}

                      <span className="luna-badge luna-badge-secondary neu-chip font-mono-code uppercase">
                        {item.entity_type === "bot" ? (
                          <Bot className="h-3 w-3" />
                        ) : (
                          <Users className="h-3 w-3" />
                        )}
                        <span>{item.entity_type}</span>
                      </span>

                      <span className="luna-badge luna-badge-muted neu-chip">
                        {SMART_LABELS[item.smart_category] || item.smart_category}
                      </span>

                      {isLeaveSuggested && (
                        <span className="luna-badge luna-badge-primary neu-chip">
                          Leave Suggested
                        </span>
                      )}
                    </div>

                    {item.unread_count > 0 && (
                      <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
                        {item.unread_count} unread
                      </span>
                    )}
                  </div>

                  <div>
                    <h3 className="text-highlight text-sm font-semibold">
                      {item.name}
                    </h3>
                    {item.username && (
                      <p
                        className="font-mono-code text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        @{item.username}
                      </p>
                    )}
                    {item.last_message && (
                      <p
                        className="mt-1 line-clamp-2 text-xs"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {item.last_message}
                      </p>
                    )}
                  </div>
                </div>

                {isGroupOrBot && (
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={leaving}
                      onClick={() => executeBulkLeave([item.id])}
                      className="luna-focus neu-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                      style={{
                        backgroundColor: "var(--surface-secondary)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Leave</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Floating Bulk Action Bar */}
      <AnimatePresence>
        {selectedIds.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="luna-card neu-card fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-3 px-5 py-3 md:bottom-6"
            style={{
              backgroundColor: "var(--surface)",
              color: "var(--text-primary)",
            }}
          >
            <span className="font-mono-code text-xs font-medium">
              {selectedIds.length} selected
            </span>

            <button
              type="button"
              disabled={leaving}
              onClick={() => {
                setSelectedIds([]);
                setConfirmBulk(false);
              }}
              className="luna-focus neu-button inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium"
              style={{ backgroundColor: "var(--surface-secondary)" }}
            >
              <X className="h-3.5 w-3.5" />
              <span>Clear</span>
            </button>

            {!confirmBulk ? (
              <button
                type="button"
                disabled={leaving}
                onClick={() => setConfirmBulk(true)}
                className="luna-focus neu-button inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: "var(--primary)", color: "#FFFFFF" }}
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Leave Selected Groups</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={leaving}
                onClick={() => executeBulkLeave(selectedIds)}
                className="luna-focus neu-button inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium disabled:opacity-50"
                style={{ backgroundColor: "var(--accent)", color: "#FFFFFF" }}
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>
                  {leaving
                    ? "Leaving..."
                    : `Confirm Leave (${selectedIds.length})`}
                </span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
