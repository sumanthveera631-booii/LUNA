import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  Bot,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  User,
  Users,
  X,
} from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { ActionSheet } from "../components/ui/ActionSheet.jsx";
import { ConfirmDialog } from "../components/ui/ConfirmDialog.jsx";
import { useOverlayEffects } from "../components/ui/OverlayModal.jsx";
import { PageHeader } from "../components/ui/PageHeader.jsx";
import { useLunaData } from "../context/LunaDataContext.jsx";
import { useProfiles } from "../context/ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import {
  TELEGRAM_SUGGESTIONS,
  TELEGRAM_TYPES,
  formatShortDate,
  getCategoryMeta,
  getSuggestionBadgeClass,
  getTelegramEntityUrl,
} from "../lib/categories.js";
import { supabase } from "../lib/supabase.js";
import { copyToClipboard, useListKeyboard } from "../lib/useListKeyboard.js";

const PAGE_SIZE = 50;

export default function TelegramControl() {
  const [searchParams, setSearchParams] = useSearchParams();
  const typeParam = searchParams.get("type") || "ALL";
  const suggestionParam = searchParams.get("suggestion") || "ALL";
  const groupParam = searchParams.get("group") || "ALL";
  const tabParam = searchParams.get("tab") === "messages" ? "messages" : "entities";

  const { activeTelegram } = useProfiles();
  const accountKey = activeTelegram?.account_key || null;
  const {
    currentScope,
    loadTelegramEntities,
    enqueueTelegramCall,
    scheduleUndoAction,
    updateTelegramEntitiesLocal,
    updateTelegramSuggestion,
    refreshStats,
    setBulkBarVisible,
    pushNotice,
  } = useLunaData();

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [confirmLeaveTarget, setConfirmLeaveTarget] = useState(null);
  const [detailItem, setDetailItem] = useState(null);
  const [actionSheetItem, setActionSheetItem] = useState(null);
  const [overrideBusy, setOverrideBusy] = useState(false);

  // Triaged Telegram messages tab state
  const [tgMessages, setTgMessages] = useState([]);
  const [tgMsgTotal, setTgMsgTotal] = useState(0);
  const [tgMsgPage, setTgMsgPage] = useState(0);
  const [tgMsgLoading, setTgMsgLoading] = useState(false);
  const [tgMsgError, setTgMsgError] = useState("");
  const [triaging, setTriaging] = useState(false);

  const detailRef = useRef(null);
  useOverlayEffects({
    open: Boolean(detailItem),
    onClose: () => setDetailItem(null),
    containerRef: detailRef,
  });

  const tgEntitiesData = currentScope.telegramEntities;
  const entities = tgEntitiesData?.entities || [];
  const typeCounts = tgEntitiesData?.type_counts || {};
  const suggestionCounts = tgEntitiesData?.suggestion_counts || {};
  const archivedCount = tgEntitiesData?.archived_count ?? 0;
  const tgLoading = currentScope.telegramLoading;
  const tgError = currentScope.telegramError;

  useEffect(() => {
    setPage(0);
    setSelectedIds([]);
  }, [accountKey, typeParam, suggestionParam, groupParam, search]);

  useEffect(() => {
    setBulkBarVisible(
      tabParam === "entities" && selectMode && selectedIds.length > 0
    );
    return () => setBulkBarVisible(false);
  }, [tabParam, selectMode, selectedIds.length, setBulkBarVisible]);

  const fetchTriagedMessages = useCallback(async () => {
    if (!supabase || !accountKey) {
      setTgMessages([]);
      setTgMsgTotal(0);
      return;
    }
    setTgMsgLoading(true);
    setTgMsgError("");
    const from = tgMsgPage * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    let query = supabase
      .from("messages")
      .select("*", { count: "exact" })
      .eq("platform", "telegram")
      .eq("account_key", accountKey);

    if (search.trim()) {
      const clean = search.trim().replace(/[,()%]/g, " ").trim();
      if (clean) {
        query = query.or(
          `title.ilike.%${clean}%,sender_name.ilike.%${clean}%,ai_summary.ilike.%${clean}%`
        );
      }
    }

    const { data, error: qErr, count } = await query
      .order("received_at", { ascending: false })
      .range(from, to);

    if (qErr) setTgMsgError(qErr.message);
    else {
      setTgMessages(data || []);
      setTgMsgTotal(count ?? 0);
    }
    setTgMsgLoading(false);
  }, [accountKey, search, tgMsgPage]);

  useEffect(() => {
    if (tabParam === "messages") {
      fetchTriagedMessages();
    }
  }, [tabParam, fetchTriagedMessages]);

  const updateParams = (patch) => {
    const next = new URLSearchParams(searchParams);
    next.delete("tab");
    for (const [k, v] of Object.entries(patch)) {
      if (!v || v === "ALL") next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next);
  };

  const setTab = (tab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "messages") next.set("tab", "messages");
    else next.delete("tab");
    setSearchParams(next);
  };

  const filteredEntities = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entities.filter((item) => {
      if (typeParam !== "ALL" && item.display_type !== typeParam) return false;
      if (suggestionParam === "ARCHIVED") {
        if (!item.is_archived) return false;
      } else if (
        suggestionParam !== "ALL" &&
        item.suggestion !== suggestionParam
      ) {
        return false;
      }
      if (groupParam !== "ALL" && item.smart_category !== groupParam) return false;
      if (!q) return true;
      return [
        item.name,
        item.username,
        item.topic,
        item.last_message,
        item.display_type,
        item.suggestion,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [entities, typeParam, suggestionParam, groupParam, search]);

  const pagedEntities = useMemo(() => {
    const start = page * PAGE_SIZE;
    return filteredEntities.slice(start, start + PAGE_SIZE);
  }, [filteredEntities, page]);

  const activeList = tabParam === "entities" ? pagedEntities : tgMessages;
  const { focusedIndex, setFocusedIndex } = useListKeyboard({
    items: activeList,
    enabled: !detailItem && !actionSheetItem && !confirmLeaveTarget,
    onOpen: (item) => setDetailItem({ type: tabParam, item }),
  });

  const leaveCandidates = useMemo(
    () =>
      entities.filter(
        (e) =>
          e.suggestion === "Leave" &&
          e.display_type !== "Person" &&
          e.entity_type !== "private"
      ),
    [entities]
  );

  const handleSelectSuggestedLeave = () => {
    setTab("entities");
    setSelectMode(true);
    setSelectedIds(leaveCandidates.map((e) => e.id));
  };

  const handleRefreshDialogs = async () => {
    if (!accountKey) return;
    await loadTelegramEntities({ accountKey, force: true });
    await refreshStats({ platform: "telegram", accountKey, silent: true });
  };

  const handleTriageUnread = async () => {
    if (!accountKey) return;
    setTriaging(true);
    setTgMsgError("");
    try {
      await enqueueTelegramCall(() =>
        apiRequest(
          `/api/triage/telegram?limit=15&account_key=${encodeURIComponent(
            accountKey
          )}`,
          { method: "POST" }
        )
      );
      await Promise.all([
        fetchTriagedMessages(),
        refreshStats({ platform: "telegram", accountKey, silent: true }),
      ]);
      pushNotice("Telegram unread triage completed.", "info");
    } catch (err) {
      setTgMsgError(err.message || "Telegram triage failed.");
    } finally {
      setTriaging(false);
    }
  };

  const handleSuggestionOverride = async (item, suggestion) => {
    if (!accountKey || !item) return;
    if (
      (item.display_type === "Person" || item.entity_type === "private") &&
      suggestion === "Leave"
    ) {
      pushNotice("Person chats cannot be marked Leave.", "error");
      return;
    }

    setOverrideBusy(true);
    try {
      const updated = await updateTelegramSuggestion({
        accountKey,
        dialogId: item.id,
        suggestion,
        reason: `Saved user override: ${suggestion}`,
      });
      setDetailItem((prev) =>
        prev?.type === "entities" && prev.item.id === item.id
          ? { type: "entities", item: { ...prev.item, ...updated } }
          : prev
      );
      pushNotice(
        `Saved "${suggestion}" for ${item.name} (preserved across resyncs).`,
        "info"
      );
    } catch (err) {
      pushNotice(err.message || "Failed to save suggestion.", "error");
    } finally {
      setOverrideBusy(false);
    }
  };

  const scheduleLeaveAfterConfirm = () => {
    if (!confirmLeaveTarget || !accountKey) return;
    const idsToLeave = confirmLeaveTarget.ids;
    const removedSnapshot = entities.filter((e) => idsToLeave.includes(e.id));
    const targetAccountKey = accountKey;
    const labelText =
      idsToLeave.length === 1
        ? `Leave "${removedSnapshot[0]?.name || idsToLeave[0]}"`
        : `Leave ${idsToLeave.length} Telegram dialogs`;

    setConfirmLeaveTarget(null);

    scheduleUndoAction({
      label: labelText,
      scopeKey: `telegram:${targetAccountKey}`,
      onOptimistic: () => {
        updateTelegramEntitiesLocal(targetAccountKey, (prev) =>
          prev.filter((item) => !idsToLeave.includes(item.id))
        );
        setSelectedIds((prev) => prev.filter((id) => !idsToLeave.includes(id)));
        setDetailItem((prev) =>
          prev?.type === "entities" && idsToLeave.includes(prev.item.id)
            ? null
            : prev
        );
      },
      onRollback: () => {
        updateTelegramEntitiesLocal(targetAccountKey, (prev) => {
          const existingIds = new Set(prev.map((x) => x.id));
          const restored = removedSnapshot.filter((x) => !existingIds.has(x.id));
          return [...restored, ...prev];
        });
      },
      execute: async () => {
        const res = await enqueueTelegramCall(() =>
          apiRequest("/api/telegram/bulk-leave", {
            method: "POST",
            body: JSON.stringify({
              dialog_ids: idsToLeave,
              account_key: targetAccountKey,
            }),
          })
        );

        const failedEntries = res?.failed || [];
        if (failedEntries.length > 0) {
          const failedSet = new Set(
            failedEntries.map((f) => Number(f.dialog_id))
          );
          const failedRows = removedSnapshot.filter((r) => failedSet.has(r.id));
          updateTelegramEntitiesLocal(targetAccountKey, (prev) => {
            const existingIds = new Set(prev.map((x) => x.id));
            return [
              ...failedRows.filter((r) => !existingIds.has(r.id)),
              ...prev,
            ];
          });
          const failedNames = failedRows.map((r) => r.name).join(", ");
          pushNotice(
            `Failed to leave ${failedEntries.length} dialog(s): ${failedNames || "see logs"}`,
            "error"
          );
        } else {
          pushNotice(
            `Left ${res?.succeeded?.length ?? idsToLeave.length} Telegram dialog(s).`,
            "info"
          );
        }
        await refreshStats({
          platform: "telegram",
          accountKey: targetAccountKey,
          silent: true,
        });
      },
    });
  };

  const buildEntityActions = (item) => {
    const openUrl = getTelegramEntityUrl(item.username);
    const canLeave =
      item.display_type !== "Person" && item.entity_type !== "private";
    const actions = [];

    if (openUrl) {
      actions.push({
        key: "open",
        label: "Open in Telegram",
        icon: ExternalLink,
        href: openUrl,
        accent: true,
      });
    }
    if (canLeave) {
      actions.push({
        key: "leave",
        label: "Leave",
        icon: LogOut,
        onClick: () =>
          setConfirmLeaveTarget({
            ids: [item.id],
            title: `Leave "${item.name}"?`,
            message:
              "Leaving removes this Telegram dialog from your account. Confirming starts a 5-second Undo window before calling Telegram.",
          }),
      });
    }
    actions.push({
      key: "copy",
      label: "Copy dialog ID",
      icon: Copy,
      onClick: () => copyToClipboard(item.id, pushNotice),
    });
    return actions;
  };

  if (!accountKey) {
    return (
      <div className="space-y-4">
        <PageHeader title="Chats" />
        <section className="luna-card neu-card space-y-3 p-5">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4" style={{ color: "var(--accent)" }} />
            <h3 className="text-sm font-bold">Telegram session required</h3>
          </div>
          <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            Sign in once via terminal to create an isolated session before browsing chats:
          </p>
          <pre className="neu-inset font-mono-code overflow-x-auto p-3 text-xs">
            cd backend && python -m app.connectors.telegram_client
          </pre>
        </section>
      </div>
    );
  }

  const entityTotalPages = Math.max(
    1,
    Math.ceil(filteredEntities.length / PAGE_SIZE)
  );
  const msgTotalPages = Math.max(1, Math.ceil(tgMsgTotal / PAGE_SIZE));

  return (
    <div className="space-y-4 pb-20">
      <PageHeader
        title={
          tabParam === "messages"
            ? "Triaged Messages"
            : typeParam !== "ALL"
              ? `${typeParam}s`
              : suggestionParam !== "ALL"
                ? suggestionParam
                : "Chats"
        }
        lastRefreshedAt={tgEntitiesData?.fetchedAt || currentScope.lastRefreshedAt}
        secondaryAction={
          tabParam === "entities"
            ? {
                label: "Sync Dialogs",
                onClick: handleRefreshDialogs,
                disabled: tgLoading,
                spinning: tgLoading,
              }
            : {
                label: "Reload",
                onClick: fetchTriagedMessages,
                disabled: tgMsgLoading,
                spinning: tgMsgLoading,
              }
        }
        primaryAction={
          tabParam === "entities"
            ? leaveCandidates.length > 0
              ? {
                  label: `Select Leave (${leaveCandidates.length})`,
                  icon: <CheckSquare className="h-3.5 w-3.5" />,
                  onClick: handleSelectSuggestedLeave,
                }
              : {
                  label: tgLoading ? "Syncing..." : "Sync Dialogs",
                  icon: (
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${tgLoading ? "animate-spin" : ""}`}
                    />
                  ),
                  onClick: handleRefreshDialogs,
                  disabled: tgLoading,
                }
            : {
                label: triaging ? "Triaging..." : "Triage Unread",
                icon: <Play className="h-3.5 w-3.5" />,
                onClick: handleTriageUnread,
                disabled: triaging,
              }
        }
      />

      {/* Tabs & Filter Chips */}
      <div className="luna-card neu-card space-y-3 p-3.5 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="neu-inset inline-flex gap-1 p-1">
            <button
              type="button"
              onClick={() => setTab("entities")}
              className="luna-focus tap-target-sm-md rounded-lg px-3 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor:
                  tabParam === "entities" ? "var(--primary)" : "transparent",
                color:
                  tabParam === "entities"
                    ? "#FFFFFF"
                    : "var(--text-secondary)",
              }}
            >
              All Chats{" "}
              <span className="luna-count ml-1 opacity-80">
                {tgEntitiesData ? tgEntitiesData.total : "—"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTab("messages")}
              className="luna-focus tap-target-sm-md rounded-lg px-3 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor:
                  tabParam === "messages" ? "var(--primary)" : "transparent",
                color:
                  tabParam === "messages"
                    ? "#FFFFFF"
                    : "var(--text-secondary)",
              }}
            >
              Unread Triage{" "}
              <span className="luna-count ml-1 opacity-80">
                {currentScope.stats?.total_messages ?? "—"}
              </span>
            </button>
          </div>

          {tabParam === "entities" && (
            <button
              type="button"
              onClick={() => {
                setSelectMode((prev) => {
                  if (prev) setSelectedIds([]);
                  return !prev;
                });
              }}
              aria-pressed={selectMode}
              className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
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
          )}
        </div>

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              tabParam === "entities"
                ? "Search chats, topics, @usernames, or previews..."
                : "Search triaged Telegram messages..."
            }
            className="luna-focus neu-inset tap-target w-full py-2 pr-3 pl-9 text-base md:min-h-[38px] md:text-sm"
            style={{ backgroundColor: "var(--surface)" }}
          />
        </div>

        {tabParam === "entities" && (
          <div className="space-y-2">
            {/* Dialog Type Filter Chips */}
            <div className="chip-scroll" role="tablist" aria-label="Dialog type filter">
              <button
                type="button"
                onClick={() => updateParams({ type: "ALL", group: "ALL" })}
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor:
                    typeParam === "ALL" && groupParam === "ALL"
                      ? "var(--primary)"
                      : "var(--surface-secondary)",
                  color:
                    typeParam === "ALL" && groupParam === "ALL"
                      ? "#FFFFFF"
                      : "var(--text-secondary)",
                }}
              >
                All{" "}
                <span className="luna-count ml-1 opacity-80">
                  {tgEntitiesData ? tgEntitiesData.total : "—"}
                </span>
              </button>

              {TELEGRAM_TYPES.map((dtype) => {
                const active = typeParam === dtype;
                return (
                  <button
                    key={dtype}
                    type="button"
                    onClick={() => updateParams({ type: dtype, group: "ALL" })}
                    className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                    style={{
                      backgroundColor: active
                        ? "var(--primary)"
                        : "var(--surface-secondary)",
                      color: active ? "#FFFFFF" : "var(--text-secondary)",
                    }}
                  >
                    {dtype}{" "}
                    <span className="luna-count ml-1 opacity-80">
                      {typeCounts[dtype] ?? (tgEntitiesData ? 0 : "—")}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Suggestion & Archived Filter Chips */}
            <div className="chip-scroll" role="tablist" aria-label="Suggestion filter">
              <button
                type="button"
                onClick={() => updateParams({ suggestion: "ALL" })}
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor:
                    suggestionParam === "ALL"
                      ? "var(--primary)"
                      : "var(--surface-secondary)",
                  color:
                    suggestionParam === "ALL"
                      ? "#FFFFFF"
                      : "var(--text-secondary)",
                }}
              >
                All suggestions
              </button>

              {TELEGRAM_SUGGESTIONS.map((sug) => {
                const active = suggestionParam === sug;
                return (
                  <button
                    key={sug}
                    type="button"
                    onClick={() => updateParams({ suggestion: sug })}
                    className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                    style={{
                      backgroundColor: active
                        ? "var(--primary)"
                        : "var(--surface-secondary)",
                      color: active ? "#FFFFFF" : "var(--text-secondary)",
                    }}
                  >
                    {sug}{" "}
                    <span className="luna-count ml-1 opacity-80">
                      {suggestionCounts[sug] ?? (tgEntitiesData ? 0 : "—")}
                    </span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => updateParams({ suggestion: "ARCHIVED" })}
                className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                style={{
                  backgroundColor:
                    suggestionParam === "ARCHIVED"
                      ? "var(--primary)"
                      : "var(--surface-secondary)",
                  color:
                    suggestionParam === "ARCHIVED"
                      ? "#FFFFFF"
                      : "var(--text-secondary)",
                }}
              >
                Archived{" "}
                <span className="luna-count ml-1 opacity-80">
                  {tgEntitiesData ? archivedCount : "—"}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {(tgError || tgMsgError) && (
        <div
          className="luna-card neu-card flex items-center justify-between gap-3 p-4 text-xs"
          style={{ backgroundColor: "var(--surface-tertiary)" }}
        >
          <span>{tabParam === "entities" ? tgError : tgMsgError}</span>
          <button
            type="button"
            onClick={
              tabParam === "entities" ? handleRefreshDialogs : fetchTriagedMessages
            }
            className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
          >
            Retry
          </button>
        </div>
      )}

      {/* List Body */}
      <div className="luna-card neu-card p-2 sm:p-3">
        {tabParam === "entities" ? (
          tgLoading && entities.length === 0 ? (
            <div className="space-y-2 p-1">
              <div className="luna-skeleton h-16" />
              <div className="luna-skeleton h-16" />
              <div className="luna-skeleton h-16" />
            </div>
          ) : pagedEntities.length === 0 ? (
            <div className="p-8 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
              No Telegram chats match this filter.
            </div>
          ) : (
            <div className="space-y-1">
              {pagedEntities.map((item, idx) => {
                const isPerson =
                  item.display_type === "Person" ||
                  item.entity_type === "private";
                const isSelected = selectedIds.includes(item.id);
                const isRowFocused = focusedIndex === idx;
                const rowActions = buildEntityActions(item);

                return (
                  <motion.div
                    key={item.id}
                    layout="position"
                    className={`luna-row group flex items-start justify-between gap-2 p-3 ${
                      isRowFocused ? "luna-row-selected" : ""
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      {selectMode && !isPerson && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedIds((prev) =>
                              prev.includes(item.id)
                                ? prev.filter((x) => x !== item.id)
                                : [...prev, item.id]
                            )
                          }
                          aria-label={`Select ${item.name}`}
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
                          setDetailItem({ type: "entities", item });
                        }}
                        className="luna-focus min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="luna-badge luna-badge-secondary">
                            {item.display_type === "Bot" ? (
                              <Bot className="h-3 w-3" />
                            ) : item.display_type === "Person" ? (
                              <User className="h-3 w-3" />
                            ) : (
                              <Users className="h-3 w-3" />
                            )}
                            <span>{item.display_type}</span>
                          </span>
                          <span className="luna-badge luna-badge-muted">
                            {item.topic}
                          </span>
                          <span
                            className={`luna-badge ${getSuggestionBadgeClass(
                              item.suggestion
                            )}`}
                          >
                            {item.suggestion}
                          </span>
                          {item.user_override && (
                            <span className="luna-badge luna-badge-muted">
                              Saved
                            </span>
                          )}
                          {item.is_archived && (
                            <span className="luna-badge luna-badge-muted">
                              <Archive className="h-3 w-3" />
                              <span>Archived</span>
                            </span>
                          )}
                          {item.unread_count > 0 && (
                            <span className="luna-badge luna-badge-primary ml-auto">
                              {item.unread_count} unread
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
                          <h3 className="text-highlight line-clamp-1 text-sm font-semibold">
                            {item.name}
                          </h3>
                          {item.username && (
                            <span
                              className="font-mono-code text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              @{item.username}
                            </span>
                          )}
                        </div>

                        {item.last_message && (
                          <p
                            className="mt-1 line-clamp-1 text-xs"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {item.last_message}
                          </p>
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

                    <button
                      type="button"
                      aria-label={`More actions for ${item.name}`}
                      onClick={() => setActionSheetItem(item)}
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
          )
        ) : tgMsgLoading && tgMessages.length === 0 ? (
          <div className="space-y-2 p-1">
            <div className="luna-skeleton h-16" />
            <div className="luna-skeleton h-16" />
          </div>
        ) : tgMessages.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-8 text-center">
            <span className="text-sm" style={{ color: "var(--text-secondary)" }}>
              No triaged Telegram messages recorded yet.
            </span>
            <button
              type="button"
              onClick={handleTriageUnread}
              disabled={triaging}
              className="luna-focus neu-button tap-target luna-btn luna-btn-primary disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{triaging ? "Triaging..." : "Triage Unread"}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            {tgMessages.map((msg, idx) => {
              const meta = getCategoryMeta(msg.category);
              return (
                <button
                  key={msg.id}
                  type="button"
                  onClick={() => {
                    setFocusedIndex(idx);
                    setDetailItem({ type: "messages", item: msg });
                  }}
                  className={`luna-focus luna-row block w-full p-3 text-left ${
                    focusedIndex === idx ? "luna-row-selected" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`luna-badge ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                    {msg.subcategory && (
                      <span className="luna-badge luna-badge-muted">
                        {msg.subcategory}
                      </span>
                    )}
                    <span
                      className="font-mono-code ml-auto text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatShortDate(msg.received_at)}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <MessageSquare
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <span className="truncate text-sm font-semibold">
                      {msg.title || msg.sender_name}
                    </span>
                  </div>
                  {msg.ai_summary && (
                    <p
                      className="mt-1 line-clamp-1 text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {msg.ai_summary}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination */}
      {tabParam === "entities" && filteredEntities.length > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Prev</span>
          </button>
          <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
            Page {page + 1} of {entityTotalPages} · {filteredEntities.length} chats
          </span>
          <button
            type="button"
            disabled={page + 1 >= entityTotalPages}
            onClick={() => setPage((p) => p + 1)}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {tabParam === "messages" && tgMsgTotal > PAGE_SIZE && (
        <div className="flex items-center justify-between gap-3 pt-1">
          <button
            type="button"
            disabled={tgMsgPage === 0 || tgMsgLoading}
            onClick={() => setTgMsgPage((p) => Math.max(0, p - 1))}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Prev</span>
          </button>
          <span className="luna-count text-xs" style={{ color: "var(--text-muted)" }}>
            Page {tgMsgPage + 1} of {msgTotalPages}
          </span>
          <button
            type="button"
            disabled={tgMsgPage + 1 >= msgTotalPages || tgMsgLoading}
            onClick={() => setTgMsgPage((p) => p + 1)}
            className="luna-focus neu-button tap-target luna-btn luna-btn-surface disabled:opacity-40"
          >
            <span>Next</span>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Multi-Select Floating Bulk Leave Bar */}
      <AnimatePresence>
        {tabParam === "entities" && selectMode && selectedIds.length > 0 && (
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
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-secondary"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() =>
                  setConfirmLeaveTarget({
                    ids: selectedIds,
                    title: `Leave ${selectedIds.length} Telegram dialogs?`,
                    message:
                      "Leaving removes these Telegram dialogs from your account. Confirming starts a 5-second Undo window before calling Telegram.",
                  })
                }
                className="luna-focus neu-button tap-target-sm-md luna-btn luna-btn-primary"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Leave Selected</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Action Sheet */}
      <ActionSheet
        open={Boolean(actionSheetItem)}
        title={actionSheetItem?.name}
        subtitle={
          actionSheetItem?.username
            ? `@${actionSheetItem.username}`
            : actionSheetItem?.display_type
        }
        actions={actionSheetItem ? buildEntityActions(actionSheetItem) : []}
        onClose={() => setActionSheetItem(null)}
      />

      {/* Explicit Leave Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmLeaveTarget)}
        title={confirmLeaveTarget?.title || "Confirm leave"}
        message={confirmLeaveTarget?.message || ""}
        confirmLabel="Confirm Leave"
        onCancel={() => setConfirmLeaveTarget(null)}
        onConfirm={scheduleLeaveAfterConfirm}
      />

      {/* Detail Sheet */}
      <AnimatePresence>
        {detailItem && (
          <div className="fixed inset-0 z-[60] flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setDetailItem(null)}
              className="fixed inset-0"
              style={{ backgroundColor: "var(--scrim)" }}
            />
            <motion.aside
              ref={detailRef}
              role="dialog"
              aria-modal="true"
              aria-label="Telegram details"
              tabIndex={-1}
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              className="luna-surface-elevated relative z-10 flex h-[100dvh] w-full flex-col overflow-y-auto rounded-none p-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.25rem+env(safe-area-inset-bottom))] md:max-w-lg md:rounded-l-2xl md:p-6"
            >
              <div className="flex items-start justify-between gap-3 pb-4">
                <div className="min-w-0">
                  <h3 className="break-words text-lg font-bold">
                    {detailItem.item.name || detailItem.item.title}
                  </h3>
                  {detailItem.item.username && (
                    <p
                      className="font-mono-code text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      @{detailItem.item.username}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setDetailItem(null)}
                  aria-label="Close details"
                  className="luna-focus neu-button tap-target inline-flex shrink-0 items-center justify-center rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface-secondary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {detailItem.type === "entities" ? (
                <div className="space-y-4 text-xs">
                  <div className="flex flex-wrap gap-2">
                    {getTelegramEntityUrl(detailItem.item.username) && (
                      <a
                        href={getTelegramEntityUrl(detailItem.item.username)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="luna-focus neu-button tap-target luna-btn luna-btn-primary"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Open in Telegram</span>
                      </a>
                    )}
                    {detailItem.item.display_type !== "Person" &&
                      detailItem.item.entity_type !== "private" && (
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmLeaveTarget({
                              ids: [detailItem.item.id],
                              title: `Leave "${detailItem.item.name}"?`,
                              message:
                                "Leaving removes this Telegram dialog from your account. Confirming starts a 5-second Undo window before calling Telegram.",
                            })
                          }
                          className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          <span>Leave</span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => copyToClipboard(detailItem.item.id, pushNotice)}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy ID</span>
                    </button>
                  </div>

                  {/* Suggestion Override Controls (survive resyncs) */}
                  <div className="luna-card-muted space-y-2.5 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Suggestion</span>
                      {detailItem.item.user_override && (
                        <span className="luna-badge luna-badge-primary">
                          Saved override
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {TELEGRAM_SUGGESTIONS.map((sug) => {
                        const isPerson =
                          detailItem.item.display_type === "Person" ||
                          detailItem.item.entity_type === "private";
                        if (isPerson && sug === "Leave") return null;
                        const active = detailItem.item.suggestion === sug;
                        return (
                          <button
                            key={sug}
                            type="button"
                            disabled={overrideBusy}
                            onClick={() =>
                              handleSuggestionOverride(detailItem.item, sug)
                            }
                            className="luna-focus neu-button tap-target-sm-md px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
                            style={{
                              backgroundColor: active
                                ? "var(--primary)"
                                : "var(--surface-secondary)",
                              color: active ? "#FFFFFF" : "var(--text-primary)",
                            }}
                          >
                            {sug}
                          </button>
                        );
                      })}
                    </div>
                    <p style={{ color: "var(--text-secondary)" }}>
                      {detailItem.item.suggestion_reason}
                    </p>
                  </div>

                  <div className="luna-card-muted space-y-2 p-4">
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Type:</span>{" "}
                      <span>{detailItem.item.display_type}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Topic:</span>{" "}
                      <span>{detailItem.item.topic}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Unread:</span>{" "}
                      <span className="font-mono-code">
                        {detailItem.item.unread_count ?? 0}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Archived:</span>{" "}
                      <span>{detailItem.item.is_archived ? "Yes" : "No"}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Dialog ID:</span>{" "}
                      <span className="font-mono-code">{detailItem.item.id}</span>
                    </div>
                  </div>

                  {detailItem.item.last_message && (
                    <div
                      className="neu-inset p-3 leading-relaxed break-words"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {detailItem.item.last_message}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4 text-xs">
                  <p className="text-sm leading-relaxed">
                    {detailItem.item.ai_summary || "No summary."}
                  </p>
                  <div className="luna-card-muted space-y-1.5 p-4">
                    <div>
                      {detailItem.item.reasoning || "No reasoning recorded."}
                    </div>
                    <div
                      className="font-mono-code pt-2"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Received: {formatShortDate(detailItem.item.received_at)}
                    </div>
                  </div>
                  {detailItem.item.snippet && (
                    <p
                      className="neu-inset p-3 leading-relaxed break-words"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {detailItem.item.snippet}
                    </p>
                  )}
                </div>
              )}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
