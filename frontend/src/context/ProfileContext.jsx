import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiRequest } from "../lib/api.js";

const STORAGE_GMAIL_KEY = "luna-active-gmail";
const STORAGE_TELEGRAM_KEY = "luna-active-telegram";
const STORAGE_PLATFORM_KEY = "luna_active_platform";

const ProfileContext = createContext({
  activePlatform: "gmail",
  setActivePlatform: () => {},
  activeAccountKey: null,
  gmailProfiles: [],
  telegramProfiles: [],
  activeGmail: null,
  activeTelegram: null,
  activeAccountKeys: [],
  loading: true,
  switching: false,
  error: "",
  refreshProfiles: async () => {},
  switchProfile: async () => {},
  addGmailProfile: async () => {},
  activateSavedTelegramProfile: async () => {},
  removeProfile: async () => {},
  registerBeforeSwitch: () => () => {},
});

function readStorage(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function writeStorage(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
}

function getInitialPlatform() {
  const saved = readStorage(STORAGE_PLATFORM_KEY);
  return saved === "telegram" ? "telegram" : "gmail";
}

export function ProfileProvider({ children }) {
  const [activePlatform, setActivePlatformState] = useState(getInitialPlatform);
  const [gmailProfiles, setGmailProfiles] = useState([]);
  const [telegramProfiles, setTelegramProfiles] = useState([]);
  const [activeGmail, setActiveGmail] = useState(null);
  const [activeTelegram, setActiveTelegram] = useState(null);
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const beforeSwitchHandlers = useRef(new Set());

  const registerBeforeSwitch = useCallback((fn) => {
    beforeSwitchHandlers.current.add(fn);
    return () => {
      beforeSwitchHandlers.current.delete(fn);
    };
  }, []);

  const runBeforeSwitch = useCallback(async () => {
    for (const handler of Array.from(beforeSwitchHandlers.current)) {
      await handler();
    }
  }, []);

  const setActivePlatform = useCallback((platform) => {
    const next = platform === "telegram" ? "telegram" : "gmail";
    setActivePlatformState(next);
    writeStorage(STORAGE_PLATFORM_KEY, next);
  }, []);

  const applyProfileState = useCallback((data) => {
    const gmailList = data?.gmail || [];
    const tgList = data?.telegram || [];
    const savedGmailKey = readStorage(STORAGE_GMAIL_KEY);
    const savedTgKey = readStorage(STORAGE_TELEGRAM_KEY);

    const resolvedGmail =
      data?.active_gmail ||
      gmailList.find((p) => p.account_key === savedGmailKey) ||
      gmailList[0] ||
      null;
    const resolvedTg =
      data?.active_telegram ||
      tgList.find((p) => p.account_key === savedTgKey) ||
      tgList[0] ||
      null;

    setGmailProfiles(gmailList);
    setTelegramProfiles(tgList);
    setActiveGmail(resolvedGmail);
    setActiveTelegram(resolvedTg);
    writeStorage(STORAGE_GMAIL_KEY, resolvedGmail?.account_key || "");
    writeStorage(STORAGE_TELEGRAM_KEY, resolvedTg?.account_key || "");
  }, []);

  const refreshProfiles = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiRequest("/api/profiles");
      applyProfileState(data);
    } catch (err) {
      setError(err.message || "Failed to load profiles.");
    } finally {
      setLoading(false);
    }
  }, [applyProfileState]);

  useEffect(() => {
    refreshProfiles();
  }, [refreshProfiles]);

  const switchProfile = useCallback(
    async (platform, accountKey) => {
      setSwitching(true);
      setError("");
      try {
        // Flush any delayed Undo-window mutations before changing active profile.
        await runBeforeSwitch();
        const activated = await apiRequest("/api/profiles/activate", {
          method: "POST",
          body: JSON.stringify({ platform, account_key: accountKey }),
        });

        if (platform === "gmail") {
          setGmailProfiles((prev) =>
            prev.map((p) =>
              p.account_key === accountKey
                ? { ...p, ...activated, is_active: true }
                : { ...p, is_active: false }
            )
          );
          setActiveGmail(activated);
          writeStorage(STORAGE_GMAIL_KEY, activated?.account_key || accountKey);
        } else {
          setTelegramProfiles((prev) =>
            prev.map((p) =>
              p.account_key === accountKey
                ? { ...p, ...activated, is_active: true }
                : { ...p, is_active: false }
            )
          );
          setActiveTelegram(activated);
          writeStorage(STORAGE_TELEGRAM_KEY, activated?.account_key || accountKey);
        }
      } catch (err) {
        setError(err.message || "Failed to switch profile.");
        throw err;
      } finally {
        setSwitching(false);
      }
    },
    [runBeforeSwitch]
  );

  const addGmailProfile = useCallback(async () => {
    setSwitching(true);
    setError("");
    try {
      await runBeforeSwitch();
      const res = await apiRequest("/api/profiles/gmail/add", {
        method: "POST",
      });
      const newProfile = res?.profile || (res?.email ? {
        platform: "gmail",
        account_key: res.email,
        display_name: res.email,
        is_active: true,
      } : null);

      if (newProfile) {
        setGmailProfiles((prev) => {
          const exists = prev.some((p) => p.account_key === newProfile.account_key);
          const updated = prev.map((p) =>
            p.account_key === newProfile.account_key
              ? { ...p, ...newProfile, is_active: true }
              : { ...p, is_active: false }
          );
          return exists ? updated : [...updated, { ...newProfile, is_active: true }];
        });
        setActiveGmail({ ...newProfile, is_active: true });
        writeStorage(STORAGE_GMAIL_KEY, newProfile.account_key);
      } else {
        await refreshProfiles();
      }
    } catch (err) {
      setError(err.message || "Failed to add Gmail profile.");
      throw err;
    } finally {
      setSwitching(false);
    }
  }, [refreshProfiles, runBeforeSwitch]);

  const activateSavedTelegramProfile = useCallback(
    async (profile) => {
      if (!profile?.account_key) {
        await refreshProfiles();
        return null;
      }
      await runBeforeSwitch();
      setTelegramProfiles((prev) => {
        const exists = prev.some((p) => p.account_key === profile.account_key);
        const updated = prev.map((p) =>
          p.account_key === profile.account_key
            ? { ...p, ...profile, is_active: true }
            : { ...p, is_active: false }
        );
        return exists ? updated : [...updated, { ...profile, is_active: true }];
      });
      setActiveTelegram({ ...profile, is_active: true });
      writeStorage(STORAGE_TELEGRAM_KEY, profile.account_key);
      return profile;
    },
    [refreshProfiles, runBeforeSwitch]
  );

  const removeProfile = useCallback(
    async (platform, accountKey) => {
      setSwitching(true);
      setError("");
      try {
        await runBeforeSwitch();
        await apiRequest(
          `/api/profiles/${platform}/${encodeURIComponent(accountKey)}`,
          { method: "DELETE" }
        );

        if (platform === "gmail") {
          setGmailProfiles((prev) => {
            const remaining = prev.filter((p) => p.account_key !== accountKey);
            const wasActive = activeGmail?.account_key === accountKey;
            const nextActive = wasActive
              ? remaining[0]
                ? { ...remaining[0], is_active: true }
                : null
              : activeGmail;
            const normalized = wasActive && nextActive
              ? remaining.map((p, idx) => ({ ...p, is_active: idx === 0 }))
              : remaining;
            setActiveGmail(nextActive);
            writeStorage(STORAGE_GMAIL_KEY, nextActive?.account_key || "");
            return normalized;
          });
        } else {
          setTelegramProfiles((prev) => {
            const remaining = prev.filter((p) => p.account_key !== accountKey);
            const wasActive = activeTelegram?.account_key === accountKey;
            const nextActive = wasActive
              ? remaining[0]
                ? { ...remaining[0], is_active: true }
                : null
              : activeTelegram;
            const normalized = wasActive && nextActive
              ? remaining.map((p, idx) => ({ ...p, is_active: idx === 0 }))
              : remaining;
            setActiveTelegram(nextActive);
            writeStorage(STORAGE_TELEGRAM_KEY, nextActive?.account_key || "");
            return normalized;
          });
        }
      } catch (err) {
        setError(err.message || "Failed to remove profile.");
        throw err;
      } finally {
        setSwitching(false);
      }
    },
    [activeGmail, activeTelegram, runBeforeSwitch]
  );

  const activeAccountKeys = useMemo(
    () =>
      [activeGmail?.account_key, activeTelegram?.account_key].filter(Boolean),
    [activeGmail, activeTelegram]
  );

  const activeAccountKey =
    activePlatform === "gmail"
      ? activeGmail?.account_key || null
      : activeTelegram?.account_key || null;

  return (
    <ProfileContext.Provider
      value={{
        activePlatform,
        setActivePlatform,
        activeAccountKey,
        gmailProfiles,
        telegramProfiles,
        activeGmail,
        activeTelegram,
        activeAccountKeys,
        loading,
        switching,
        error,
        refreshProfiles,
        switchProfile,
        addGmailProfile,
        activateSavedTelegramProfile,
        removeProfile,
        registerBeforeSwitch,
      }}
    >
      {children}
    </ProfileContext.Provider>
  );
}

export function useProfiles() {
  return useContext(ProfileContext);
}
