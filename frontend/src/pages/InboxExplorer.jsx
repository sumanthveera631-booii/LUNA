import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Calendar,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  MoreHorizontal,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { ActionSheet } from "../components/ui/ActionSheet.jsx";
import { useOverlayEffects } from "../components/ui/OverlayModal.jsx";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import {
  CATEGORIES,
  GMAIL_FOLDERS,
  GMAIL_GROUPS,
  formatShortDate,
  getCategoryMeta,
} from "../lib/categories.js";
import { getGmailMessageUrl } from "../lib/messageLinks.js";
import { supabase } from "../lib/supabase.js";
import { copyToClipboard, useListKeyboard } from "../lib/useListKeyboard.js";

const PAGE_SIZE = 50;

function isCleanupEligible(msg) {
  return (
    msg.category === "COMMERCIAL" &&
    msg.classification_status === "CLASSIFIED" &&
    msg.folder !== "SENT" &&
    msg.deletion_status !== "TRASHED"
  );
}

export default function InboxExplorer() {
  const [searchParams, setSearchParams] = useSearchParams();
  const folderParam = (searchParams.get("folder") || "ALL").toUpperCase();
  const groupParam = (searchParams.get("group") || "ALL").toUpperCase();
  const categoryParam = (searchParams.get("category") || "ALL").toUpperCase();

  const { activeGmail } = useProfiles();
  const accountKey = activeGmail?.account_key || null;
  const {
    currentScope,
    refreshStats,
    scheduleUndoAction,
    runGmailBulkWithLimit,
    setBulkBarVisible,
    pushNotice,
  } = useLunaData();

  const [messages, setMessages] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedMessage, setSelectedMessage] = useState(null);
  const [actionSheetRow, setActionSheetRow] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [lastRefreshedAt, setLastRefreshedAt] = useState(null);

  const fetchSeqRef = useRef(0);
  const detailRef = useRef(null);

  useOverlayEffects({
    open: Boolean(selectedMessage),
    onClose: () => setSelectedMessage(null),
    containerRef: detailRef,
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(0);
    setSelectedIds([]);
  }, [accountKey, folderParam, groupParam, categoryParam, debouncedSearch]);

  useEffect(() => {
    setBulkBarVisible(selectMode && selectedIds.length > 0);
    return () => setBulkBarVisible(false);
  }, [selectMode, selectedIds.length, setBulkBarVisible]);

  const fetchMessages = useCallback(
    async ({ silent = false } = {}) => {
      if (!supabase) {
        setError("Supabase client is not configured in frontend/.env.");
        setLoading(false);
        return;
      }
      if (!accountKey) {
        setMessages([]);
        setTotalCount(0);
        setLoading(false);
        return;
      }

      const seq = ++fetchSeqRef.current;
      if (!silent) setLoading(true);
      setError("");

      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      let query = supabase
        .from("messages")
        .select("*", { count: "exact" })
        .eq("platform", "gmail")
        .eq("account_key", accountKey);

      if (folderParam !== "ALL") {
        query = query.eq("folder", folderParam);
      }

      if (categoryParam !== "ALL") {
        query = query
          .eq("category", categoryParam)
          .eq("classification_status", "CLASSIFIED");
      } else if (groupParam === "PENDING_CLASSIFY") {
        query = query.eq("classification_status", "PENDING");
      } else if (groupParam !== "ALL") {
        const grp = GMAIL_GROUPS.find((g) => g.key === groupParam);
        if (grp) {
          query = query
            .in("category", grp.categories)
            .eq("classification_status", "CLASSIFIED");
        }
      }

      if (debouncedSearch) {
        const clean = debouncedSearch.replace(/[,()%]/g, " ").trim();
        if (clean) {
          query = query.or(
            `title.ilike.%${clean}%,sender_name.ilike.%${clean}%,sender_handle.ilike.%${clean}%,ai_summary.ilike.%${clean}%,subcategory.ilike.%${clean}%`
          );
        }
      }

      const { data, error: queryError, count } = await query
        .order("received_at", { ascending: false })
        .range(from, to);

      if (seq !== fetchSeqRef.current) return;

      if (queryError) {
        setError(queryError.message);
      } else {
        setMessages(data || []);
        setTotalCount(count ?? 0);
        setLastRefreshedAt(Date.now());
      }
      setLoading(false);
    },
    [accountKey, folderParam, groupParam, categoryParam, debouncedSearch, page]
  );

  useEffect(() => {
    setSelectedMessage(null);
    setSelectMode(false);
    setSelectedIds([]);
    fetchMessages();
  }, [fetchMessages]);

  const { focusedIndex, setFocusedIndex } = useListKeyboard({
    items: messages,
    enabled: !selectedMessage && !actionSheetRow,
    onOpen: (msg) => setSelectedMessage(msg),
  });

  const updateFilterParams = (patch) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (!v || v === "ALL") next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next);
  };

  const handleSyncMail = async () => {
    if (!accountKey) return;
    setSyncing(true);
    setError("");
    try {
      const folder = GMAIL_FOLDERS.some((f) => f.key === folderParam)
        ? folderParam
        : "ALL";
      const res = await apiRequest(
        `/api/scan/gmail/historical?batch_size=25&folder=${folder}&account_key=${encodeURIComponent(
          accountKey
        )}`,
        { method: "POST" }
      );
      await Promise.all([
        fetchMessages({ silent: true }),
        refreshStats({ platform: "gmail", accountKey, silent: true }),
      ]);
      pushNotice(
        `Synced +${res?.batch?.saved_metadata ?? 0} mail item(s).`,
        "info"
      );
    } catch (err) {
      setError(err.message || "Sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  const handleClassifyBatch = async () => {
    if (!accountKey) return;
    setClassifying(true);
    setError("");
    try {
      const res = await apiRequest(
        `/api/classify/gmail?batch_size=15&account_key=${encodeURIComponent(
          accountKey
        )}`,
        { method: "POST" }
      );
      await Promise.all([
        fetchMessages({ silent: true }),
        refreshStats({ platform: "gmail", accountKey, silent: true }),
      ]);
      pushNotice(`Classified ${res?.classified ?? 0} email(s).`, "info");
    } catch (err) {
      setError(err.message || "Classification failed.");
    } finally {
      setClassifying(false);
    }
  };

  const scheduleDecision = (rows, action) => {
    const eligibleRows = rows.filter(isCleanupEligible);
    if (!eligibleRows.length || !accountKey) return;
    const ids = eligibleRows.map((r) => r.id);
    const prevSnapshot = new Map(eligibleRows.map((r) => [r.id, { ...r }]));
    const targetStatus = action === "APPROVE" ? "TRASHED" : "REJECTED";

    const applyLocalUpdate = (updatesMap) => {
      setMessages((prev) =>
        prev.map((m) => (updatesMap.has(m.id) ? updatesMap.get(m.id) : m))
      );
      setSelectedMessage((prev) =>
        prev && updatesMap.has(prev.id) ? updatesMap.get(prev.id) : prev
      );
    };

    const labelVerb =
      action === "APPROVE" ? "Move to Gmail Trash" : "Mark Keep Permanently";
    scheduleUndoAction({
      label: `${labelVerb} (${ids.length} email${ids.length > 1 ? "s" : ""})`,
      scopeKey: `gmail:${accountKey}`,
      onOptimistic: () => {
        const nextMap = new Map();
        for (const r of eligibleRows) {
          nextMap.set(r.id, {
            ...r,
            deletion_status: targetStatus,
            deletion_eligible: false,
            keep_permanent: action === "KEEP",
          });
        }
        applyLocalUpdate(nextMap);
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
      },
      onRollback: (failedIds) => {
        const rollbackSet = new Set(failedIds || ids);
        const restoreMap = new Map();
        for (const id of rollbackSet) {
          if (prevSnapshot.has(id)) restoreMap.set(id, prevSnapshot.get(id));
        }
        applyLocalUpdate(restoreMap);
      },
      execute: async () => {
        const res = await runGmailBulkWithLimit(ids, action, 3);
        if (res.failed.length > 0) {
          const failedIdSet = res.failed.map((f) => f.id);
          const restoreMap = new Map();
          for (const fid of failedIdSet) {
            if (prevSnapshot.has(fid)) restoreMap.set(fid, prevSnapshot.get(fid));
          }
          applyLocalUpdate(restoreMap);
          pushNotice(
            `${res.failed.length} of ${ids.length} email action(s) failed and were restored.`,
            "error"
          );
        }
        await refreshStats({ platform: "gmail", accountKey, silent: true });
      },
    });
  };

  const handleRestore = async (msg) => {
    if (!msg?.id || !accountKey) return;
    try {
      await apiRequest("/api/cleanup/restore", {
        method: "POST",
        body: JSON.stringify({ message_id: msg.id }),
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? { ...m, deletion_status: "RESTORED", keep_permanent: true }
            : m
        )
      );
      setSelectedMessage((prev) =>
        prev?.id === msg.id
          ? { ...prev, deletion_status: "RESTORED", keep_permanent: true }
          : prev
      );
      await refreshStats({ platform: "gmail", accountKey, silent: true });
      pushNotice("Restored email from Gmail Trash.", "info");
    } catch (err) {
      setError(err.message || "Restore failed.");
    }
  };

  const toggleSelectId = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const buildRowActions = (msg) => {
    const gmailUrl = getGmailMessageUrl(msg.external_id, accountKey);
    const eligible = isCleanupEligible(msg);
    const isTrashed = msg.deletion_status === "TRASHED";

    const actions = [];
    if (gmailUrl) {
      actions.push({
        key: "open",
        label: "Open in Gmail",
        icon: ExternalLink,
        href: gmailUrl,
        accent: true,
      });
    }
    if (eligible) {
      actions.push({
        key: "trash",
        label: "Move to Trash",
        icon: Trash2,
        onClick: () => scheduleDecision([msg], "APPROVE"),
      });
    }
    if (eligible && !msg.keep_permanent) {
      actions.push({
        key: "keep",
        label: "Keep permanently",
        icon: ShieldCheck,
        onClick: () => scheduleDecision([msg], "KEEP"),
      });
    }
    if (isTrashed) {
      actions.push({
        key: "restore",
        label: "Restore from Trash",
        icon: RotateCcw,
        onClick: () => handleRestore(msg),
      });
    }
    actions.push({
      key: "copy",
      label: "Copy message ID",
      icon: Copy,
      onClick: () => copyToClipboard(msg.external_id || msg.id, pushNotice),
    });
    return actions;
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const stats = currentScope.stats;
  const unclassifiedCount = stats?.unclassified_count ?? 0;

  const selectedRows = useMemo(
    () => messages.filter((m) => selectedIds.includes(m.id)),
    [messages, selectedIds]
  );

  return (
    <div className="space-y-4 pb-20">
      <PageHeader
        title={
          categoryParam !== "ALL"
            ? getCategoryMeta(categoryParam).label
            : groupParam === "PENDING_CLASSIFY"
              ? "Unclassified"
              : groupParam !== "ALL"
                ? GMAIL_GROUPS.find((g) => g.key === groupParam)?.label || "All mail"
                : "All mail"
        }
        lastRefreshedAt={lastRefreshedAt}
        secondaryAction={
          unclassifiedCount > 0
            ? {
                label: classifying
                  ? "Classifying..."
                  : `Classify (${unclassifiedCount})`,
                onClick: handleClassifyBatch,
                disabled: classifying || !accountKey,
                spinning: classifying,
              }
            : {
                label: "Reload",
                onClick: () => fetchMessages(),
                disabled: loading || !accountKey,
                spinning: loading,
              }
        }
        primaryAction={{
          label: syncing ? "Syncing..." : "Sync Mail",
          icon: <Play className="h-3.5 w-3.5" />,
          onClick: handleSyncMail,
          disabled: syncing || !accountKey,
        }}
      />

      {/* Search, Folder Chips, Group Chips & Category Chips */}
      <div className="luna-card neu-card space-y-3 p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search subjects, senders, or summaries..."
              aria-label="Search Gmail messages"
              className="luna-focus neu-inset tap-target w-full py-2 pr-3 pl-9 text-base md:min-h-[38px] md:text-sm"
              style={{ backgroundColor: "var(--surface)" }}
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setSelectMode((prev) => {
                if (prev) setSelectedIds([]);
                return !prev;
              });
            }}
            aria-pressed={selectMode}
            className="luna-focus neu-button tap-target luna-btn luna-btn-secondary shrink-0"
            style={{
              backgroundColor: selectMode
                ? "var(--primary)"
                : "var(--surface-secondary)",
              color: selectMode ? "#FFFFFF" : "var(--text-primary)",
            }}
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span>{selectMode ? "Done" : "Select"}</span>
          </button>
        </div>

        {/* Folder Filter Chips */}
        <div className="chip-scroll" role="tablist" aria-label="Folder filter">
          {GMAIL_FOLDERS.map((folder) => {
            const active = folderParam === folder.key;
            const folderCount =
              folder.key === "ALL"
                ? stats?.total_messages
                : stats?.folder_counts?.[folder.key];
            return (
              <button
                key={folder.key}
                type="button"
                onClick={() => updateFilterParams({ folder: folder.key })}
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: active
                    ? "var(--primary)"
                    : "var(--surface-secondary)",
                  color: active ? "#FFFFFF" : "var(--text-secondary)",
                }}
              >
                {folder.label}{" "}
                <span className="luna-count ml-1 opacity-80">
                  {folderCount ?? "—"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Grouped & Category Filter Chips */}
        <div className="chip-scroll" role="tablist" aria-label="Category filter">
          <button
            type="button"
            onClick={() =>
              updateFilterParams({ group: "ALL", category: "ALL" })
            }
            className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor:
                groupParam === "ALL" && categoryParam === "ALL"
                  ? "var(--primary)"
                  : "var(--surface-secondary)",
              color:
                groupParam === "ALL" && categoryParam === "ALL"
                  ? "#FFFFFF"
                  : "var(--text-secondary)",
            }}
          >
            All categories{" "}
            <span className="luna-count ml-1 opacity-80">
              {stats?.classified_count ?? "—"}
            </span>
          </button>

          {GMAIL_GROUPS.map((grp) => {
            const active = groupParam === grp.key && categoryParam === "ALL";
            return (
              <button
                key={grp.key}
                type="button"
                onClick={() =>
                  updateFilterParams({ group: grp.key, category: "ALL" })
                }
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: active
                    ? "var(--primary)"
                    : "var(--surface-secondary)",
                  color: active ? "#FFFFFF" : "var(--text-secondary)",
                }}
              >
                {grp.label}{" "}
                <span className="luna-count ml-1 opacity-80">
                  {stats?.group_counts?.[grp.key] ?? "—"}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() =>
              updateFilterParams({
                group: "PENDING_CLASSIFY",
                category: "ALL",
              })
            }
            className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
            style={{
              backgroundColor:
                groupParam === "PENDING_CLASSIFY"
                  ? "var(--primary)"
                  : "var(--surface-secondary)",
              color:
                groupParam === "PENDING_CLASSIFY"
                  ? "#FFFFFF"
                  : "var(--text-secondary)",
            }}
          >
            Unclassified{" "}
            <span className="luna-count ml-1 opacity-80">
              {stats?.unclassified_count ?? "—"}
            </span>
          </button>

          {CATEGORIES.map((cat) => {
            const active = categoryParam === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() =>
                  updateFilterParams({ category: cat.key, group: "ALL" })
                }
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor: active
                    ? "var(--primary)"
                    : "var(--surface-secondary)",
                  color: active ? "#FFFFFF" : "var(--text-secondary)",
                }}
              >
                {cat.label}{" "}
                <span className="luna-count ml-1 opacity-80">
                  {stats?.category_counts?.[cat.key] ?? "—"}
                </span>
              </button>
            );
          })}
        </div>

        {selectMode && messages.length > 0 && (
          <div className="flex items-center justify-between gap-2 pt-1 text-xs">
            <button
              type="button"
              onClick={() =>
                setSelectedIds(
                  selectedIds.length === messages.length
                    ? []
                    : messages.map((m) => m.id)
                )
              }
              className="luna-focus neu-chip tap-target-sm-md px-3 py-1.5 font-semibold"
              style={{
                backgroundColor: "var(--surface-secondary)",
                color: "var(--accent)",
              }}
            >
              {selectedIds.length === messages.length
                ? "Clear page"
                : `Select page (${messages.length})`}
            </button>
            <span className="luna-count" style={{ color: "var(--text-muted)" }}>
              {totalCount} total matches
            </span>
          </div>
        )}
      </div>

      {error && (
        <div
          className="luna-card neu-card flex items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => fetchMessages()}
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      {/* Message List */}
      <div className="luna-card neu-card p-2 sm:p-3">
        {!accountKey ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 p-6 text-sm"
            style={{ color: "var(--text-secondary)" }}
          >
            <span>No Gmail account connected.</span>
            <Link
              to="/settings"
              className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
            >
              Connect in Settings
            </Link>
          </div>
        ) : loading && messages.length === 0 ? (
          <div className="space-y-2 p-1">
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No Gmail messages match this filter.
            </span>
            <button
              type="button"
              onClick={handleSyncMail}
              disabled={syncing}
              className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{syncing ? "Syncing..." : "Sync Mail"}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            {messages.map((msg, idx) => {
              const isPendingClassify = msg.classification_status === "PENDING";
              const meta = getCategoryMeta(msg.category);
              const isSelected = selectedIds.includes(msg.id);
              const isRowFocused =
                selectedMessage?.id === msg.id || focusedIndex === idx;
              const rowActions = buildRowActions(msg);

              return (
                <motion.div
                  key={msg.id}
                  layout="position"
                  className={`luna-row group flex items-start justify-between gap-2 p-3 ${
                    isRowFocused ? "luna-row-selected" : ""
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    {selectMode && (
                      <button
                        type="button"
                        onClick={() => toggleSelectId(msg.id)}
                        aria-label={`Select ${msg.title || msg.sender_name}`}
                        className="luna-focus tap-target flex shrink-0 items-center justify-center rounded-lg"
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

                    <button
                      type="button"
                      onClick={() => {
                        setFocusedIndex(idx);
                        setSelectedMessage(msg);
                      }}
                      className="luna-focus min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        {isPendingClassify ? (
                          <span className="luna-badge luna-badge-muted">
                            Unclassified
                          </span>
                        ) : (
                          <span className={`luna-badge ${meta.badgeClass}`}>
                            {meta.label}
                          </span>
                        )}
                        {msg.folder && msg.folder !== "INBOX" && (
                          <span className="luna-badge luna-badge-secondary">
                            {msg.folder}
                          </span>
                        )}
                        {!isPendingClassify && msg.subcategory && (
                          <span className="luna-badge luna-badge-muted">
                            {msg.subcategory}
                          </span>
                        )}
                        {(msg.keep_permanent ||
                          (msg.deletion_status &&
                            msg.deletion_status !== "NONE")) && (
                          <span className="luna-badge luna-badge-muted">
                            {msg.keep_permanent ? "KEPT" : msg.deletion_status}
                          </span>
                        )}
                        <span
                          className="font-mono-code ml-auto text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatShortDate(msg.received_at)}
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <h3 className="text-highlight line-clamp-1 text-sm font-semibold">
                          {msg.title || "(No subject)"}
                        </h3>
                        <span
                          className="truncate text-xs"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {msg.sender_name}
                        </span>
                      </div>

                      {msg.ai_summary ? (
                        <p
                          className="mt-1 line-clamp-1 text-xs"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {msg.ai_summary}
                        </p>
                      ) : (
                        msg.snippet && (
                          <p
                            className="mt-1 line-clamp-1 text-xs"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {msg.snippet}
                          </p>
                        )
                      )}
                    </button>
                  </div>

                  {/* Desktop Hover / Focus Row Actions */}
                  <div className="hidden shrink-0 items-center gap-1 md:flex md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                    {rowActions.map((act) => {
                      const Icon = act.icon;
                      if (act.href) {
                        return (
                          <a
                            key={act.key}
                            href={act.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={act.label}
                            title={act.label}
                            className="luna-focus neu-chip inline-flex h-8 w-8 items-center justify-center"
                            style={{
                              backgroundColor: "var(--surface-secondary)",
                              color: "var(--accent)",
                            }}
                          >
                            <Icon className="h-3.5 w-3.5" />
                          </a>
                        );
                      }
                      return (
                        <button
                          key={act.key}
                          type="button"
                          onClick={act.onClick}
                          aria-label={act.label}
                          title={act.label}
                          className="luna-focus neu-chip inline-flex h-8 w-8 items-center justify-center"
                          style={{
                            backgroundColor: "var(--surface-secondary)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </button>
                      );
                    })}
                  </div>

                  {/* Mobile single More button */}
                  <button
                    type="button"
                    aria-label={`More actions for ${msg.title || msg.sender_name}`}
                    onClick={() => setActionSheetRow(msg)}
                    className="luna-focus neu-chip tap-target inline-flex shrink-0 items-center justify-center md:hidden"
                    style={{
                      backgroundColor: "var(--surface-secondary)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination (50 per page) */}
      {totalCount > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <button
            type="button"
            disabled={page === 0 || loading}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Prev</span>
          </button>
          <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
            Page {page + 1} of {totalPages} · {totalCount} items
          </span>
          <button
            type="button"
            disabled={page + 1 >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Multi-Select Floating Bulk Action Bar */}
      <AnimatePresence>
        {selectMode && selectedIds.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated fixed right-3 bottom-4 left-3 z-40 mx-auto flex max-w-lg flex-wrap items-center justify-between gap-2.5 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3"
          >
            <span className="luna-count text-xs font-semibold">
              {selectedIds.length} selected
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary"
              >
                Clear
              </button>
              {selectedRows.some(isCleanupEligible) && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      scheduleDecision(
                        selectedRows.filter((r) => isCleanupEligible(r) && !r.keep_permanent),
                        "KEEP"
                      )
                    }
                    className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-surface"
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      scheduleDecision(
                        selectedRows.filter(isCleanupEligible),
                        "APPROVE"
                      )
                    }
                    className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
                  >
                    Trash
                  </button>
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Bottom Action Sheet */}
      <ActionSheet
        open={Boolean(actionSheetRow)}
        title={actionSheetRow?.title || "(No subject)"}
        subtitle={actionSheetRow?.sender_name}
        actions={actionSheetRow ? buildRowActions(actionSheetRow) : []}
        onClose={() => setActionSheetRow(null)}
      />

      {/* Detail Sheet */}
      <AnimatePresence>
        {selectedMessage && (
          <div className="fixed inset-0 z-[60] flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setSelectedMessage(null)}
              className="fixed inset-0"
              style={{ backgroundColor: "var(--scrim)" }}
            />

            <motion.aside
              ref={detailRef}
              role="dialog"
              aria-modal="true"
              aria-label="Message details"
              tabIndex={-1}
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              className="luna-surface-elevated relative z-10 flex h-[100dvh] w-full flex-col overflow-y-auto rounded-none p-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:max-w-lg md:rounded-l-2xl md:p-6"
            >
              <div className="flex items-start justify-between gap-3 pb-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`luna-badge ${
                        getCategoryMeta(selectedMessage.category).badgeClass
                      }`}
                    >
                      {selectedMessage.classification_status === "PENDING"
                        ? "UNCLASSIFIED"
                        : selectedMessage.category}
                    </span>
                    {selectedMessage.folder && (
                      <span className="luna-badge luna-badge-secondary">
                        {selectedMessage.folder}
                      </span>
                    )}
                    {selectedMessage.subcategory && (
                      <span className="luna-badge luna-badge-muted">
                        {selectedMessage.subcategory}
                      </span>
                    )}
                  </div>
                  <h3 className="mt-3 break-words text-lg font-bold">
                    {selectedMessage.title || "(No subject)"}
                  </h3>
                  <p
                    className="mt-1 break-all text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {selectedMessage.sender_name}{" "}
                    {selectedMessage.sender_handle
                      ? `<${selectedMessage.sender_handle}>`
                      : ""}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedMessage(null)}
                  aria-label="Close message details"
                  className="luna-focus neu-button tap-target inline-flex shrink-0 items-center justify-center rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface-secondary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-wrap gap-2 pb-4">
                {getGmailMessageUrl(selectedMessage.external_id, accountKey) && (
                  <a
                    href={getGmailMessageUrl(
                      selectedMessage.external_id,
                      accountKey
                    )}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Open in Gmail</span>
                  </a>
                )}
                {isCleanupEligible(selectedMessage) && (
                  <>
                    <button
                      type="button"
                      onClick={() => scheduleDecision([selectedMessage], "KEEP")}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Keep</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        scheduleDecision([selectedMessage], "APPROVE")
                      }
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Move to Trash</span>
                    </button>
                  </>
                )}
                {selectedMessage.deletion_status === "TRASHED" && (
                  <button
                    type="button"
                    onClick={() => handleRestore(selectedMessage)}
                    className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Restore from Trash</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(
                      selectedMessage.external_id || selectedMessage.id,
                      pushNotice
                    )
                  }
                  className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy ID</span>
                </button>
              </div>

              <div className="space-y-4 text-sm">
                <div>
                  <div
                    className="flex items-center gap-1.5 text-xs font-semibold"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Sparkles
                      className="h-3.5 w-3.5"
                      style={{ color: "var(--accent)" }}
                    />
                    <span>Summary</span>
                  </div>
                  <p className="mt-1.5 leading-relaxed">
                    {selectedMessage.ai_summary ||
                      (selectedMessage.classification_status === "PENDING"
                        ? "Synced metadata only — awaiting classification."
                        : "No summary.")}
                  </p>
                </div>

                <div className="luna-card-muted p-4">
                  <div
                    className="text-xs font-semibold"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Reasoning
                  </div>
                  <p
                    className="mt-1.5 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {selectedMessage.reasoning || "None"}
                  </p>

                  <div className="font-mono-code mt-4 grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Confidence:
                      </span>{" "}
                      <span>
                        {selectedMessage.confidence != null
                          ? `${Math.round(Number(selectedMessage.confidence) * 100)}%`
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Priority:
                      </span>{" "}
                      <span>{selectedMessage.priority || "—"}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Action required:
                      </span>{" "}
                      <span>{selectedMessage.action_required ? "Yes" : "No"}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>
                        Deadline:
                      </span>{" "}
                      <span className="inline-flex items-center gap-1">
                        {selectedMessage.deadline && (
                          <Calendar className="h-3 w-3" />
                        )}
                        {selectedMessage.deadline || "None"}
                      </span>
                    </div>
                  </div>
                </div>

                {selectedMessage.snippet && (
                  <div>
                    <div
                      className="text-xs font-semibold"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Snippet
                    </div>
                    <p
                      className="neu-inset mt-1.5 p-3 text-xs leading-relaxed break-words"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {selectedMessage.snippet}
                    </p>
                  </div>
                )}
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
