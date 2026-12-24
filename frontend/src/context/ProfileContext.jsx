import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  removeProfile: async () => {},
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
        await apiRequest("/api/profiles/activate", {
          method: "POST",
          body: JSON.stringify({ platform, account_key: accountKey }),
        });
        writeStorage(
          platform === "gmail" ? STORAGE_GMAIL_KEY : STORAGE_TELEGRAM_KEY,
          accountKey
        );
        const data = await apiRequest("/api/profiles");
        applyProfileState(data);
      } catch (err) {
        setError(err.message || "Failed to switch profile.");
      } finally {
        setSwitching(false);
      }
    },
    [applyProfileState]
  );

  const addGmailProfile = useCallback(async () => {
    setSwitching(true);
    setError("");
    try {
      await apiRequest("/api/profiles/gmail/add", { method: "POST" });
      const data = await apiRequest("/api/profiles");
      applyProfileState(data);
    } catch (err) {
      setError(err.message || "Failed to add Gmail profile.");
    } finally {
      setSwitching(false);
    }
  }, [applyProfileState]);

  const removeProfile = useCallback(
    async (platform, accountKey) => {
      setSwitching(true);
      setError("");
      try {
        await apiRequest(
          `/api/profiles/${platform}/${encodeURIComponent(accountKey)}`,
          { method: "DELETE" }
        );
        const data = await apiRequest("/api/profiles");
        applyProfileState(data);
      } catch (err) {
        setError(err.message || "Failed to remove profile.");
      } finally {
        setSwitching(false);
      }
    },
    [applyProfileState]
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
        removeProfile,
      }}
    >
      {children}
    </ProfileContext.Provider>
  );
}

export function useProfiles() {
  return useContext(ProfileContext);
}
