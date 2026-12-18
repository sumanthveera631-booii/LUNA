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
import { apiRequest } from "../../lib/api.js";
import { formatShortDate } from "../../lib/categories.js";
import { getMessageUrl } from "../../lib/messageLinks.js";
import { supabase } from "../../lib/supabase.js";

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

export function ChatDrawer() {
  const [isOpen, setIsOpen] = useState(false);
  const [platform, setPlatform] = useState("all");
  const [provider, setProvider] = useState("auto");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState([]);
  const [connectedEmail, setConnectedEmail] = useState(null);
  const [gmailNotice, setGmailNotice] = useState("");
  const endRef = useRef(null);

  useEffect(() => {
    let active = true;
    async function loadConnectedEmail() {
      try {
        const acct = await apiRequest("/api/accounts/status");
        const liveEmail =
          acct?.gmail?.email || acct?.settings?.active_gmail_email || "";
        if (active && liveEmail) {
          setConnectedEmail(liveEmail);
          return;
        }
      } catch {
        // Fall back to Supabase luna_settings when backend is unreachable.
      }

      if (supabase) {
        const { data } = await supabase
          .from("luna_settings")
          .select("active_gmail_email")
          .eq("id", 1)
          .limit(1);
        if (active && data?.[0]?.active_gmail_email) {
          setConnectedEmail(data[0].active_gmail_email);
        }
      }
    }

    loadConnectedEmail();
    return () => {
      active = false;
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, isOpen]);

  const sendQuestion = async (rawText) => {
    const question = (rawText ?? input).trim();
    if (!question || loading) return;

    setInput("");
    const userEntry = {
      id: `u-${Date.now()}`,
      role: "user",
      text: question,
    };
    setMessages((prev) => [...prev, userEntry]);
    setLoading(true);

    try {
      const res = await apiRequest("/api/chat/ask", {
        method: "POST",
        body: JSON.stringify({
          question,
          platform,
          provider,
        }),
      });
      let sources = res.sources || [];
      const missingExternalIds = sources
        .filter((s) => s.platform === "gmail" && !s.external_id && s.id)
        .map((s) => s.id);
      if (missingExternalIds.length > 0 && supabase) {
        const { data: extRows } = await supabase
          .from("messages")
          .select("id, external_id")
          .in("id", missingExternalIds);
        if (extRows?.length) {
          const extMap = Object.fromEntries(
            extRows.map((row) => [row.id, row.external_id])
          );
          sources = sources.map((src) => ({
            ...src,
            external_id: src.external_id || extMap[src.id],
          }));
        }
      }
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: res.answer,
          providerUsed: res.provider_used,
          fallbackUsed: Boolean(res.fallback_used),
          sources,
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

  return (
    <>
      {/* Global Launcher Button */}
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label="Open LUNA Chat"
        className="luna-focus neu-button fixed right-4 bottom-20 z-40 inline-flex items-center gap-2 rounded-full px-4 py-3 text-xs font-medium md:right-6 md:bottom-6"
        style={{
          backgroundColor: "var(--primary)",
          color: "#FFFFFF",
        }}
      >
        <MessageCircle className="h-4 w-4" />
        <span className="text-highlight">Ask LUNA</span>
      </button>

      {/* Half-Page Slide-Over Chat Drawer */}
      <AnimatePresence>
        {isOpen && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsOpen(false)}
              className="fixed inset-0 bg-black/55 backdrop-blur-[2px]"
            />

            <motion.section
              role="dialog"
              aria-label="Ask LUNA Chat Drawer"
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-full max-w-[720px] flex-col p-5 sm:p-6 md:w-[50vw]"
              style={{
                backgroundColor: "var(--background)",
                color: "var(--text-primary)",
                boxShadow: "-16px 0 36px var(--shadow)",
              }}
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-4 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Sparkles
                      className="h-4 w-4"
                      style={{ color: "var(--accent)" }}
                    />
                    <h2 className="text-highlight font-editorial text-2xl font-medium">
                      Ask LUNA
                    </h2>
                  </div>
                  <p
                    className="mt-1 text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Grounded search across your indexed Gmail &amp; Telegram messages.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  aria-label="Close LUNA Chat"
                  className="luna-focus neu-button rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Controls: Platform & AI Provider */}
              <div className="luna-card neu-card mb-4 flex flex-wrap items-center justify-between gap-3 p-3.5">
                <div className="flex items-center gap-1.5" role="group" aria-label="Platform filter">
                  {PLATFORMS.map((item) => {
                    const active = platform === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setPlatform(item.key)}
                        className="luna-focus neu-button px-3 py-1 text-xs font-medium"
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

                <div className="flex items-center gap-1.5" role="group" aria-label="AI provider">
                  {PROVIDERS.map((item) => {
                    const active = provider === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setProvider(item.key)}
                        className="luna-focus neu-chip px-2.5 py-1 text-[11px] font-medium"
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

              {/* Conversation Body */}
              <div className="neu-inset flex-1 space-y-4 overflow-y-auto p-4" style={{ backgroundColor: "var(--surface)" }}>
                {messages.length === 0 ? (
                  <div className="space-y-3 py-4">
                    <p
                      className="text-xs font-medium uppercase tracking-wider"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Quick Starters
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {STARTER_PROMPTS.map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => sendQuestion(prompt)}
                          className="luna-focus neu-button px-3.5 py-2 text-left text-xs font-medium"
                          style={{
                            backgroundColor: "var(--surface-secondary)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <span className="text-highlight">{prompt}</span>
                        </button>
                      ))}
                    </div>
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
                          entry.role === "user" ? "neu-button" : "luna-card neu-card"
                        } max-w-[92%] rounded-2xl px-4 py-3 text-xs leading-relaxed`}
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
                            <span className="luna-badge luna-badge-primary neu-chip font-mono-code">
                              {String(entry.providerUsed || "ai").toUpperCase()}
                              {entry.fallbackUsed ? " · FALLBACK" : ""}
                            </span>

                            {entry.sources?.length > 0 && (
                              <div className="space-y-1.5 pt-1">
                                {entry.sources.map((src) => {
                                  const srcUrl = getMessageUrl(src, connectedEmail);
                                  const cardInner = (
                                    <>
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--text-primary)" }}>
                                          {src.platform === "telegram" ? (
                                            <MessageSquare className="h-3 w-3" />
                                          ) : (
                                            <Mail className="h-3 w-3" />
                                          )}
                                          <span>{src.sender_name}</span>
                                        </span>
                                        <span className="inline-flex items-center gap-1.5 font-mono-code" style={{ color: "var(--text-muted)" }}>
                                          <span>{formatShortDate(src.received_at)}</span>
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
                                      <div className="text-highlight mt-0.5 font-medium" style={{ color: "var(--text-primary)" }}>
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
                                      className="luna-focus neu-inset block rounded-xl p-2.5 text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-secondary)",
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
                                          "Save your Gmail email in Settings → Connected Accounts first."
                                        )
                                      }
                                      className="luna-focus neu-inset block w-full rounded-xl p-2.5 text-left text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-secondary)",
                                      }}
                                    >
                                      {cardInner}
                                    </button>
                                  ) : (
                                    <div
                                      key={src.id}
                                      className="neu-inset rounded-xl p-2.5 text-[11px]"
                                      style={{
                                        backgroundColor: "var(--surface)",
                                        color: "var(--text-secondary)",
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
                  <div
                    className="luna-badge luna-badge-muted neu-chip font-mono-code"
                  >
                    Searching Supabase &amp; generating answer...
                  </div>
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
              <form onSubmit={handleSubmit} className="mt-4 flex items-center gap-2.5">
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask about emails, deadlines, offers, or Telegram chats..."
                  className="luna-focus neu-inset flex-1 px-4 py-2.5 text-sm placeholder:text-[var(--text-muted)]"
                  style={{
                    backgroundColor: "var(--surface)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="submit"
                  disabled={loading || !input.trim()}
                  aria-label="Send message"
                  className="luna-focus neu-button inline-flex items-center justify-center p-3 disabled:opacity-50"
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
