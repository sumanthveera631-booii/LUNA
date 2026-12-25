import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useProfiles } from "./ProfileContext.jsx";
import { apiRequest } from "../lib/api.js";
import { supabase } from "../lib/supabase.js";

const UNDO_DELAY_MS = 5000;
const EMPTY_SCOPE = {
  stats: null,
  statsLoading: false,
  statsError: "",
  scanStatus: null,
  telegramEntities: null,
  telegramLoading: false,
  telegramError: "",
  telegramApprovalCount: null,
  lastRefreshedAt: null,
};

const LunaDataContext = createContext({
  scopeKey: "",
  currentScope: EMPTY_SCOPE,
  schedulerStatus: null,
  healthState: { connected: false, label: "Checking" },
  pendingActions: [],
  notices: [],
  bulkBarVisible: false,
  setBulkBarVisible: () => {},
  dismissNotice: () => {},
  refreshStats: async () => {},
  loadTelegramEntities: async () => {},
  enqueueTelegramCall: async () => {},
  scheduleUndoAction: () => "",
  undoPendingAction: () => {},
  flushPendingActions: async () => {},
  runGmailBulkWithLimit: async () => ({ succeeded: [], failed: [] }),
  updateTelegramEntitiesLocal: () => {},
  updateTelegramSuggestion: async () => null,
  adjustApprovalCountLocal: () => {},
  adjustStatsLocal: () => {},
});

export function makeScopeKey(platform, accountKey) {
  return `${platform}:${accountKey || "none"}`;
}

export function LunaDataProvider({ children }) {
  const { activePlatform, activeAccountKey, registerBeforeSwitch } =
    useProfiles();
  const scopeKey = makeScopeKey(activePlatform, activeAccountKey);

  const [scopes, setScopes] = useState({});
  const [schedulerStatus, setSchedulerStatus] = useState(null);
  const [healthState, setHealthState] = useState({
    connected: false,
    label: "Checking",
  });
  const [pendingActions, setPendingActions] = useState([]);
  const [notices, setNotices] = useState([]);
  const [bulkBarVisible, setBulkBarVisible] = useState(false);

  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;

  const requestSeqRef = useRef({});
  const telegramMutexRef = useRef(Promise.resolve());
  const scopesRef = useRef(scopes);
  scopesRef.current = scopes;

  // Map<actionId, { action, timerId, executed }>
  const pendingMapRef = useRef(new Map());

  const pushNotice = useCallback((text, tone = "info") => {
    const id = `n-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setNotices((prev) => [...prev.slice(-3), { id, text, tone }]);
    return id;
  }, []);

  const dismissNotice = useCallback((id) => {
    setNotices((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const patchScope = useCallback((targetKey, updater) => {
    setScopes((prev) => {
      const current = prev[targetKey] || EMPTY_SCOPE;
      const next =
        typeof updater === "function" ? updater(current) : { ...current, ...updater };
      return { ...prev, [targetKey]: next };
    });
  }, []);

  const enqueueTelegramCall = useCallback((fn) => {
    const run = telegramMutexRef.current.then(
      () => fn(),
      () => fn()
    );
    telegramMutexRef.current = run.catch(() => {});
    return run;
  }, []);

  const nextToken = useCallback((slot) => {
    const next = (requestSeqRef.current[slot] || 0) + 1;
    requestSeqRef.current[slot] = next;
    return next;
  }, []);

  const isLatest = useCallback((slot, token, expectedScope) => {
    return (
      requestSeqRef.current[slot] === token &&
      activeScopeRef.current === expectedScope
    );
  }, []);

  // Poll /health every 30s to drive sidebar pulse dot
  useEffect(() => {
    let alive = true;
    async function checkHealth() {
      try {
        const health = await apiRequest("/health");
        if (!alive) return;
        setHealthState({
          connected: Boolean(health?.status === "ok" && health?.db_connected),
          label: health?.db_connected ? "Connected" : "DB Offline",
        });
      } catch {
        if (!alive) return;
        setHealthState({ connected: false, label: "API Offline" });
      }
    }
    checkHealth();
    const timer = setInterval(checkHealth, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const refreshStats = useCallback(
    async ({ platform = activePlatform, accountKey = activeAccountKey, silent = false } = {}) => {
      const targetScope = makeScopeKey(platform, accountKey);
      if (!accountKey) {
        patchScope(targetScope, {
          stats: null,
          scanStatus: null,
          telegramApprovalCount: null,
          statsLoading: false,
          statsError: "",
        });
        return null;
      }

      const token = nextToken(`stats:${targetScope}`);
      const hasCached = Boolean(scopesRef.current[targetScope]?.stats);
      if (!silent && !hasCached) {
        patchScope(targetScope, { statsLoading: true, statsError: "" });
      } else {
        patchScope(targetScope, { statsError: "" });
      }

      try {
        const params = new URLSearchParams();
        params.set("platform", platform);
        params.append("account_key", accountKey);

        const requests = [
          apiRequest(`/api/stats?${params.toString()}`),
          apiRequest("/api/scheduler/status"),
        ];

        if (platform === "gmail") {
          requests.push(
            apiRequest(
              `/api/scan/status?account_key=${encodeURIComponent(accountKey)}`
            )
          );
        } else if (supabase) {
          requests.push(
            supabase
              .from("approval_queue")
              .select("id", { count: "exact", head: true })
              .eq("platform", "telegram")
              .eq("account_key", accountKey)
              .eq("status", "PENDING")
          );
        } else {
          requests.push(Promise.resolve({ count: null }));
        }

        const [statsRes, schedRes, thirdRes] = await Promise.all(requests);
        setSchedulerStatus(schedRes);

        if (!isLatest(`stats:${targetScope}`, token, activeScopeRef.current)) {
          return null;
        }

        patchScope(targetScope, {
          stats: statsRes,
          scanStatus: platform === "gmail" ? thirdRes || null : null,
          telegramApprovalCount:
            platform === "telegram" ? thirdRes?.count ?? 0 : null,
          statsLoading: false,
          statsError: "",
          lastRefreshedAt: Date.now(),
        });
        return statsRes;
      } catch (err) {
        if (!isLatest(`stats:${targetScope}`, token, activeScopeRef.current)) {
          return null;
        }
        patchScope(targetScope, {
          statsLoading: false,
          statsError: err.message || "Failed to load metrics.",
        });
        return null;
      }
    },
    [activeAccountKey, activePlatform, isLatest, nextToken, patchScope]
  );

  const loadTelegramEntities = useCallback(
    async ({ accountKey = activeAccountKey, force = false } = {}) => {
      if (!accountKey) return null;
      const targetScope = makeScopeKey("telegram", accountKey);
      const existing = scopesRef.current[targetScope]?.telegramEntities;
      if (existing && !force) {
        return existing;
      }

      const token = nextToken(`tg:${targetScope}`);
      patchScope(targetScope, {
        telegramLoading: true,
        telegramError: "",
      });

      try {
        const res = await enqueueTelegramCall(() =>
          apiRequest(
            `/api/telegram/entities?account_key=${encodeURIComponent(
              accountKey
            )}&refresh=${force ? "true" : "false"}`
          )
        );
        const entities = res?.entities || [];
        const payload = {
          account_key: res?.account_key || accountKey,
          entities,
          type_counts: res?.type_counts || {},
          suggestion_counts: res?.suggestion_counts || {},
          smart_counts: res?.smart_counts || {},
          archived_count: res?.archived_count ?? 0,
          total: res?.total ?? entities.length,
          fetchedAt: Date.now(),
        };

        // Store under targetScope even if user navigated away, so switching back has fresh data.
        patchScope(targetScope, {
          telegramEntities: payload,
          telegramLoading: false,
          telegramError: "",
          lastRefreshedAt: Date.now(),
        });
        if (!isLatest(`tg:${targetScope}`, token, activeScopeRef.current)) {
          return payload;
        }
        return payload;
      } catch (err) {
        patchScope(targetScope, {
          telegramLoading: false,
          telegramError: err.message || "Failed to load Telegram entities.",
        });
        return null;
      }
    },
    [activeAccountKey, enqueueTelegramCall, isLatest, nextToken, patchScope]
  );

  // Auto-load stats on active platform/profile switch, and Telegram entities once per profile.
  useEffect(() => {
    refreshStats({ platform: activePlatform, accountKey: activeAccountKey });
    if (activePlatform === "telegram" && activeAccountKey) {
      loadTelegramEntities({ accountKey: activeAccountKey, force: false });
    }
  }, [activePlatform, activeAccountKey, refreshStats, loadTelegramEntities]);

  const recomputeTelegramMeta = (entitiesList) => {
    const typeCounts = { Group: 0, Channel: 0, Bot: 0, Person: 0 };
    const suggestionCounts = { Keep: 0, Review: 0, Leave: 0 };
    const smartCounts = {};
    let archivedCount = 0;
    for (const item of entitiesList) {
      if (item.display_type) {
        typeCounts[item.display_type] = (typeCounts[item.display_type] || 0) + 1;
      }
      if (item.suggestion) {
        suggestionCounts[item.suggestion] =
          (suggestionCounts[item.suggestion] || 0) + 1;
      }
      if (item.smart_category) {
        smartCounts[item.smart_category] =
          (smartCounts[item.smart_category] || 0) + 1;
      }
      if (item.is_archived) archivedCount += 1;
    }
    return {
      type_counts: typeCounts,
      suggestion_counts: suggestionCounts,
      smart_counts: smartCounts,
      archived_count: archivedCount,
      total: entitiesList.length,
    };
  };

  const updateTelegramEntitiesLocal = useCallback(
    (accountKey, updater) => {
      const targetScope = makeScopeKey("telegram", accountKey);
      patchScope(targetScope, (cur) => {
        if (!cur.telegramEntities) return cur;
        const nextEntities = updater(cur.telegramEntities.entities);
        return {
          ...cur,
          telegramEntities: {
            ...cur.telegramEntities,
            entities: nextEntities,
            ...recomputeTelegramMeta(nextEntities),
          },
        };
      });
    },
    [patchScope]
  );

  const updateTelegramSuggestion = useCallback(
    async ({ accountKey = activeAccountKey, dialogId, suggestion, reason = "" }) => {
      if (!accountKey) return null;
      const updated = await apiRequest(
        `/api/telegram/dialogs/${encodeURIComponent(dialogId)}/suggestion`,
        {
          method: "POST",
          body: JSON.stringify({
            account_key: accountKey,
            suggestion,
            reason: reason || undefined,
          }),
        }
      );
      updateTelegramEntitiesLocal(accountKey, (list) =>
        list.map((item) =>
          Number(item.id) === Number(dialogId) ? { ...item, ...updated } : item
        )
      );
      return updated;
    },
    [activeAccountKey, updateTelegramEntitiesLocal]
  );

  const adjustApprovalCountLocal = useCallback(
    (accountKey, delta) => {
      const targetScope = makeScopeKey("telegram", accountKey);
      patchScope(targetScope, (cur) => {
        if (cur.telegramApprovalCount == null) return cur;
        return {
          ...cur,
          telegramApprovalCount: Math.max(0, cur.telegramApprovalCount + delta),
        };
      });
    },
    [patchScope]
  );

  const adjustStatsLocal = useCallback(
    (platform, accountKey, updater) => {
      const targetScope = makeScopeKey(platform, accountKey);
      patchScope(targetScope, (cur) => {
        if (!cur.stats) return cur;
        return {
          ...cur,
          stats: updater(cur.stats),
        };
      });
    },
    [patchScope]
  );

  const syncPendingState = useCallback(() => {
    setPendingActions(
      Array.from(pendingMapRef.current.values()).map((entry) => entry.action)
    );
  }, []);

  const commitEntry = useCallback(
    async (id) => {
      const entry = pendingMapRef.current.get(id);
      if (!entry || entry.executed) return;
      entry.executed = true;
      clearTimeout(entry.timerId);
      pendingMapRef.current.delete(id);
      syncPendingState();

      const { action } = entry;
      try {
        const result = await action.execute();
        if (action.onSuccess) {
          await action.onSuccess(result);
        }
      } catch (err) {
        if (action.onRollback) {
          action.onRollback(null, err);
        }
        pushNotice(err.message || `${action.label} failed — restored.`, "error");
      }
    },
    [pushNotice, syncPendingState]
  );

  const scheduleUndoAction = useCallback(
    ({ label, scopeKey: actionScope, execute, onOptimistic, onRollback, onSuccess }) => {
      const id = `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const action = {
        id,
        label,
        scopeKey: actionScope || activeScopeRef.current,
        createdAt: Date.now(),
        durationMs: UNDO_DELAY_MS,
        execute,
        onRollback,
        onSuccess,
      };

      if (onOptimistic) {
        onOptimistic();
      }

      const timerId = setTimeout(() => {
        commitEntry(id);
      }, UNDO_DELAY_MS);

      pendingMapRef.current.set(id, { action, timerId, executed: false });
      syncPendingState();
      return id;
    },
    [commitEntry, syncPendingState]
  );

  const undoPendingAction = useCallback(
    (id) => {
      const entry = pendingMapRef.current.get(id);
      if (!entry || entry.executed) return;
      clearTimeout(entry.timerId);
      pendingMapRef.current.delete(id);
      syncPendingState();
      if (entry.action.onRollback) {
        entry.action.onRollback(null, null);
      }
    },
    [syncPendingState]
  );

  const flushPendingActions = useCallback(async () => {
    const entries = Array.from(pendingMapRef.current.values());
    if (entries.length === 0) return;
    await Promise.all(entries.map((entry) => commitEntry(entry.action.id)));
  }, [commitEntry]);

  // Register pre-switch flush on ProfileContext
  useEffect(() => {
    return registerBeforeSwitch(flushPendingActions);
  }, [flushPendingActions, registerBeforeSwitch]);

  // Cancel & roll back pending Undo actions if app goes to background on mobile/desktop.
  const backgroundCancelledRef = useRef(0);
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        const entries = Array.from(pendingMapRef.current.values());
        if (entries.length > 0) {
          let cancelled = 0;
          for (const entry of entries) {
            if (!entry.executed) {
              clearTimeout(entry.timerId);
              pendingMapRef.current.delete(entry.action.id);
              if (entry.action.onRollback) {
                entry.action.onRollback(null, null);
              }
              cancelled += 1;
            }
          }
          if (cancelled > 0) {
            backgroundCancelledRef.current += cancelled;
            syncPendingState();
          }
        }
      } else if (
        document.visibilityState === "visible" &&
        backgroundCancelledRef.current > 0
      ) {
        const count = backgroundCancelledRef.current;
        backgroundCancelledRef.current = 0;
        pushNotice(
          `Cancelled ${count} pending action${count > 1 ? "s" : ""} while app was in background — restored.`,
          "info"
        );
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [pushNotice, syncPendingState]);

  const runGmailBulkWithLimit = useCallback(async (items, action, maxConcurrent = 3) => {
    const queue = [...items];
    const succeeded = [];
    const failed = [];

    async function worker() {
      while (queue.length > 0) {
        const msgId = queue.shift();
        try {
          await apiRequest("/api/cleanup/decision", {
            method: "POST",
            body: JSON.stringify({ message_id: msgId, action }),
          });
          succeeded.push(msgId);
        } catch (err) {
          failed.push({ id: msgId, error: err.message || "Request failed" });
        }
      }
    }

    const workers = Array.from(
      { length: Math.min(maxConcurrent, Math.max(1, items.length)) },
      () => worker()
    );
    await Promise.all(workers);
    return { succeeded, failed };
  }, []);

  const currentScope = useMemo(
    () => scopes[scopeKey] || EMPTY_SCOPE,
    [scopeKey, scopes]
  );

  return (
    <LunaDataContext.Provider
      value={{
        scopeKey,
        currentScope,
        schedulerStatus,
        healthState,
        pendingActions,
        notices,
        bulkBarVisible,
        setBulkBarVisible,
        dismissNotice,
        refreshStats,
        loadTelegramEntities,
        enqueueTelegramCall,
        scheduleUndoAction,
        undoPendingAction,
        flushPendingActions,
        runGmailBulkWithLimit,
        updateTelegramEntitiesLocal,
        updateTelegramSuggestion,
        adjustApprovalCountLocal,
        adjustStatsLocal,
        pushNotice,
      }}
    >
      {children}
    </LunaDataContext.Provider>
  );
}

export function useLunaData() {
  return useContext(LunaDataContext);
}
