import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ExternalLink,
  Mail,
  MessageCircle,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { useLunaData } from "../../context/LunaDataContext.jsx";
import { useProfiles } from "../../context/ProfileContext.jsx";
import { apiRequest } from "../../lib/api.js";
import { formatShortDate } from "../../lib/categories.js";
import { getMessageUrl } from "../../lib/messageLinks.js";
import { useOverlayEffects } from "../ui/OverlayModal.jsx";

const STARTER_PROMPTS = [
  "Any job or internship offer letters?",
  "Upcoming deadlines this week",
  "Important unread Telegram messages",
  "Recent payments & receipts",
];

const PLATFORMS = [
  { key: "all", label: "All" },
  { key: "gmail", label: "Gmail" },
  { key: "telegram", label: "Telegram" },
];

const PROVIDERS = [
  { key: "auto", label: "Auto" },
  { key: "gemini", label: "Gemini" },
  { key: "groq", label: "Groq" },
];

export function ChatDrawer({ externalOpen = false, onExternalOpenChange }) {
  const { activePlatform, activeGmail, activeTelegram, activeAccountKeys } =
    useProfiles();
  const { pendingActions, notices, bulkBarVisible } = useLunaData();
  const connectedEmail = activeGmail?.account_key || null;

  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = externalOpen || internalOpen;
  const setOpen = (val) => {
    setInternalOpen(val);
    onExternalOpenChange?.(val);
  };

  const [platform, setPlatform] = useState(activePlatform || "gmail");
  const [provider, setProvider] = useState("auto");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);
  const [gmailNotice, setGmailNotice] = useState("");

  const sheetRef = useRef(null);
  const inputRef = useRef(null);
  const endRef = useRef(null);

  useOverlayEffects({
    open: isOpen,
    onClose: () => setOpen(false),
    containerRef: sheetRef,
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    setPlatform(activePlatform);
  }, [activePlatform]);

  useEffect(() => {
    if (isOpen) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isOpen]);

  const sendQuestion = async (rawText) => {
    const question = (rawText ?? input).trim();
    if (!question || loading) return;

    setInput("");
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", text: question },
    ]);
    setLoading(true);

    try {
      const scopedAccountKey =
        platform === "gmail"
          ? activeGmail?.account_key || null
          : platform === "telegram"
            ? activeTelegram?.account_key || null
            : null;
      const scopedAccountKeys =
        platform === "all" && activeAccountKeys.length > 0
          ? activeAccountKeys
          : null;

      const res = await apiRequest("/api/chat/ask", {
        method: "POST",
        body: JSON.stringify({
          question,
          platform,
          provider,
          account_key: scopedAccountKey,
          account_keys: scopedAccountKeys,
        }),
      });
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.answer,
          providerUsed: res.provider_used,
          fallbackUsed: Boolean(res.fallback_used),
          sources: res.sources || [],
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: "assistant",
          text: `Unable to query LUNA: ${err.message || "Request failed."}`,
          providerUsed: provider === "auto" ? "router" : provider,
          fallbackUsed: false,
          sources: [],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    sendQuestion();
  };

  const hideMobileFab =
    pendingActions.length > 0 || notices.length > 0 || Boolean(bulkBarVisible);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open LUNA Chat"
        className={`luna-focus neu-button tap-target fixed right-4 bottom-4 z-40 inline-flex items-center gap-2 rounded-full px-4 py-3 text-xs font-semibold transition-opacity md:right-6 md:bottom-6 ${
          hideMobileFab ? "pointer-events-none opacity-0 md:pointer-events-auto md:opacity-100" : ""
        }`}
        style={{
          backgroundColor: "var(--primary)",
          color: "#FFFFFF",
          marginBottom: "env(safe-area-inset-bottom)",
        }}
      >
        <MessageCircle className="h-4 w-4" />
        <span className="text-highlight">Ask LUNA</span>
      </button>

      <AnimatePresence>
        {isOpen && (
          <div className="fixed inset-0 z-[60] flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setOpen(false)}
              className="fixed inset-0"
              style={{ backgroundColor: "var(--scrim)" }}
            />

            <motion.section
              ref={sheetRef}
              role="dialog"
              aria-modal="true"
              aria-label="Ask LUNA Chat"
              tabIndex={-1}
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              className="luna-surface-elevated relative z-10 flex h-[100dvh] w-full flex-col rounded-none p-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] md:w-[50vw] md:max-w-[720px] md:rounded-l-2xl md:p-6"
              style={{ backgroundColor: "var(--background)" }}
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-3 pb-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4" style={{ color: "var(--accent)" }} />
                  <h2 className="text-base font-bold sm:text-lg">Ask LUNA</h2>
                </div>

                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close LUNA Chat"
                  className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Scope & Provider Controls */}
              <div className="luna-card neu-card mb-3 flex flex-wrap items-center justify-between gap-2.5 p-3">
                <div
                  className="chip-scroll"
                  role="group"
                  aria-label="Platform filter"
                >
                  {PLATFORMS.map((item) => {
                    const active = platform === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setPlatform(item.key)}
                        className="luna-focus neu-button tap-target-sm-md shrink-0 px-3 py-1.5 text-xs font-semibold"
                        style={{
                          backgroundColor: active
                            ? "var(--primary)"
                            : "var(--surface-secondary)",
                          color: active ? "#FFFFFF" : "var(--text-secondary)",
                        }}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <div
                  className="flex items-center gap-1.5"
                  role="group"
                  aria-label="AI provider"
                >
                  {PROVIDERS.map((item) => {
                    const active = provider === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setProvider(item.key)}
                        className="luna-focus neu-chip tap-target-sm-md px-2.5 py-1.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: active
                            ? "var(--surface-tertiary)"
                            : "var(--surface-secondary)",
                          color: active
                            ? "var(--accent)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Scrollable Messages */}
              <div
                className="neu-inset min-h-0 flex-1 space-y-3 overflow-y-auto p-3 sm:p-4"
                style={{ backgroundColor: "var(--surface)" }}
              >
                {messages.length === 0 ? (
                  <div className="flex flex-wrap gap-2 py-1">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => sendQuestion(prompt)}
                        className="luna-focus neu-button tap-target px-3.5 py-2 text-left text-xs font-semibold"
                        style={{
                          backgroundColor: "var(--surface-secondary)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                ) : (
                  messages.map((entry) => (
                    <div
                      key={entry.id}
                      className={`flex flex-col ${
                        entry.role === "user" ? "items-end" : "items-start"
                      }`}
                    >
                      <div
                        className={`${
                          entry.role === "user"
                            ? "neu-button"
                            : "luna-card neu-card"
                        } max-w-[94%] rounded-2xl px-4 py-3 text-xs leading-relaxed`}
                        style={{
                          backgroundColor:
                            entry.role === "user"
                              ? "var(--primary)"
                              : "var(--surface-secondary)",
                          color:
                            entry.role === "user"
                              ? "#FFFFFF"
                              : "var(--text-primary)",
                        }}
                      >
                        <p className="whitespace-pre-wrap">{entry.text}</p>

                        {entry.role === "assistant" && (
                          <div className="mt-3 space-y-2">
                            <span className="luna-badge luna-badge-primary">
                              {String(entry.providerUsed || "ai").toUpperCase()}
                              {entry.fallbackUsed ? " · FALLBACK" : ""}
                            </span>

                            {entry.sources?.length > 0 && (
                              <div className="space-y-1.5 pt-1">
                                {entry.sources.map((src) => {
                                  const srcUrl = getMessageUrl(
                                    src,
                                    connectedEmail
                                  );
                                  const cardInner = (
                                    <>
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold">
                                          {src.platform === "telegram" ? (
                                            <MessageSquare className="h-3 w-3 shrink-0" />
                                          ) : (
                                            <Mail className="h-3 w-3 shrink-0" />
                                          )}
                                          <span className="truncate">
                                            {src.sender_name}
                                          </span>
                                        </span>
                                        <span
                                          className="font-mono-code inline-flex shrink-0 items-center gap-1.5"
                                          style={{ color: "var(--text-muted)" }}
                                        >
                                          <span>
                                            {formatShortDate(src.received_at)}
                                          </span>
                                          {src.platform === "gmail" && (
                                            <ExternalLink
                                              className="h-3 w-3"
                                              style={{
                                                color: srcUrl
                                                  ? "var(--accent)"
                                                  : "var(--text-muted)",
                                              }}
                                            />
                                          )}
                                        </span>
                                      </div>
                                      <div className="mt-0.5 truncate font-semibold">
                                        {src.title || "(No subject)"}
                                      </div>
                                    </>
                                  );

                                  return srcUrl ? (
                                    <a
                                      key={src.id}
                                      href={srcUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={() => setGmailNotice("")}
                                      className="luna-focus luna-row block rounded-xl p-2.5 text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {cardInner}
                                    </a>
                                  ) : src.platform === "gmail" ? (
                                    <button
                                      key={src.id}
                                      type="button"
                                      onClick={() =>
                                        setGmailNotice(
                                          "Select a Gmail profile in the Profile Switcher first."
                                        )
                                      }
                                      className="luna-focus luna-row block w-full rounded-xl p-2.5 text-left text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {cardInner}
                                    </button>
                                  ) : (
                                    <div
                                      key={src.id}
                                      className="rounded-xl p-2.5 text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {cardInner}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}

                {loading && (
                  <div className="luna-badge luna-badge-muted">Thinking...</div>
                )}
                {gmailNotice && (
                  <p
                    className="font-mono-code text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {gmailNotice}
                  </p>
                )}
                <div ref={endRef} />
              </div>

              {/* Input Form */}
              <form
                onSubmit={handleSubmit}
                className="mt-3 flex shrink-0 items-center gap-2"
              >
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask about emails, deadlines, or chats..."
                  className="luna-focus neu-inset tap-target flex-1 px-4 py-2.5 text-base md:text-sm"
                  style={{
                    backgroundColor: "var(--surface)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim()}
                  aria-label="Send message"
                  className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-3 disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--primary)",
                    color: "#FFFFFF",
                  }}
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </motion.section>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
