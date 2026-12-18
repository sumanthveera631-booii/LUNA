import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Calendar,
  ExternalLink,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { apiRequest } from "../lib/api.js";
import { supabase } from "../lib/supabase.js";
import { CATEGORIES, formatShortDate, getCategoryMeta } from "../lib/categories.js";
import { getGmailMessageUrl, getMessageUrl } from "../lib/messageLinks.js";

export default function InboxExplorer() {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [gmailNotice, setGmailNotice] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [platformFilter, setPlatformFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMessage, setSelectedMessage] = useState(null);
  const [connectedEmail, setConnectedEmail] = useState(null);

  const loadConnectedEmail = useCallback(async () => {
    try {
      const acct = await apiRequest("/api/accounts/status");
      const liveEmail =
        acct?.gmail?.email || acct?.settings?.active_gmail_email || "";
      if (liveEmail) {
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
      if (data?.[0]?.active_gmail_email) {
        setConnectedEmail(data[0].active_gmail_email);
      }
    }
  }, []);

  const fetchMessages = useCallback(async () => {
    if (!supabase) {
      setError("Supabase client is not configured in frontend/.env.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    const { data, error: queryError } = await supabase
      .from("messages")
      .select("*")
      .order("received_at", { ascending: false })
      .limit(200);

    if (queryError) {
      setError(queryError.message);
    } else {
      setMessages(data || []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadConnectedEmail();
    fetchMessages();
  }, [loadConnectedEmail, fetchMessages]);

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return messages.filter((msg) => {
      if (categoryFilter !== "ALL" && msg.category !== categoryFilter) {
        return false;
      }
      if (platformFilter !== "ALL" && msg.platform !== platformFilter) {
        return false;
      }
      if (!q) return true;
      return [
        msg.title,
        msg.sender_name,
        msg.sender_handle,
        msg.ai_summary,
        msg.subcategory,
      ]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q));
    });
  }, [messages, categoryFilter, platformFilter, searchQuery]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-highlight font-editorial inline-block text-2xl font-medium tracking-tight sm:text-3xl">
            Inbox Explorer
          </h2>
          <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
            Unified Gmail and Telegram stream indexed across the 7-category hierarchy.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchMessages}
          disabled={loading}
          className="luna-focus neu-button inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium disabled:opacity-50"
          style={{
            backgroundColor: "var(--surface)",
            color: "var(--text-primary)",
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Sync</span>
        </button>
      </div>

      {/* Filters */}
      <div className="luna-card neu-card space-y-3 rounded-xl p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search subject, sender, summary, or subcategory..."
              className="luna-focus neu-inset w-full rounded-lg py-2 pr-3 pl-9 text-sm placeholder:text-[var(--text-muted)]"
              style={{
                backgroundColor: "var(--surface)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div className="flex items-center gap-1.5">
            {["ALL", "gmail", "telegram"].map((platform) => {
              const active = platformFilter === platform;
              return (
                <button
                  key={platform}
                  type="button"
                  onClick={() => setPlatformFilter(platform)}
                  className="luna-focus neu-button rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors"
                  style={{
                    backgroundColor: active
                      ? "var(--primary)"
                      : "var(--surface-secondary)",
                    color: active ? "#FFFFFF" : "var(--text-secondary)",
                  }}
                >
                  {platform === "ALL" ? "All Platforms" : platform}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter("ALL")}
            className="luna-focus neu-button rounded-full px-3 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor:
                categoryFilter === "ALL"
                  ? "var(--primary)"
                  : "var(--surface-secondary)",
              color:
                categoryFilter === "ALL" ? "#FFFFFF" : "var(--text-secondary)",
            }}
          >
            All ({messages.length})
          </button>
          {CATEGORIES.map((cat) => {
            const active = categoryFilter === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategoryFilter(cat.key)}
                className="luna-focus neu-button rounded-full px-3 py-1 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active
                    ? "var(--primary)"
                    : "var(--surface-secondary)",
                  color: active ? "#FFFFFF" : "var(--text-secondary)",
                }}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div
          className="neu-card rounded-xl px-4 py-3 text-xs"
          style={{
            backgroundColor: "var(--surface-tertiary)",
          }}
        >
          {error}
        </div>
      )}

      {gmailNotice && (
        <div
          className="neu-inset rounded-xl px-4 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--surface-secondary)",
            color: "var(--text-secondary)",
          }}
        >
          {gmailNotice}
        </div>
      )}

      {/* Message List */}
      <div className="space-y-2.5">
        {loading && messages.length === 0 ? (
          <div className="luna-card neu-card rounded-xl p-8 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            Loading classified messages...
          </div>
        ) : filteredMessages.length === 0 ? (
          <div className="luna-card neu-card rounded-xl p-8 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
            No messages match the current filters.
          </div>
        ) : (
          filteredMessages.map((msg) => {
            const meta = getCategoryMeta(msg.category);
            const gmailUrl = getMessageUrl(msg, connectedEmail);
            return (
              <div
                key={msg.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedMessage(msg)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedMessage(msg);
                  }
                }}
                className="luna-card neu-card luna-focus w-full cursor-pointer rounded-xl p-4 text-left transition-colors"
                style={{
                  boxShadow:
                    selectedMessage?.id === msg.id
                      ? "0 0 0 2px var(--accent), -8px -8px 20px var(--neu-shadow-light), 8px 8px 20px var(--neu-shadow-dark)"
                      : undefined,
                }}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="luna-badge luna-badge-muted neu-chip">
                      {msg.platform === "telegram" ? (
                        <MessageSquare className="h-3 w-3" />
                      ) : (
                        <Mail className="h-3 w-3" />
                      )}
                      <span className="uppercase">{msg.platform}</span>
                    </span>
                    <span className={`luna-badge neu-chip ${meta.badgeClass}`}>
                      {meta.label}
                    </span>
                    {msg.subcategory && (
                      <span className="luna-badge luna-badge-muted neu-chip">
                        {msg.subcategory}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {msg.platform === "gmail" &&
                      (gmailUrl ? (
                        <a
                          href={gmailUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Open email in Gmail"
                          onClick={(e) => {
                            e.stopPropagation();
                            setGmailNotice("");
                          }}
                          className="luna-focus neu-chip inline-flex items-center justify-center p-1.5"
                          style={{
                            backgroundColor: "var(--surface-secondary)",
                            color: "var(--accent)",
                          }}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          aria-label="Open email in Gmail"
                          title="Save your Gmail email in Settings → Connected Accounts first."
                          onClick={(e) => {
                            e.stopPropagation();
                            setGmailNotice(
                              "Save your Gmail email in Settings → Connected Accounts first."
                            );
                          }}
                          className="luna-focus neu-chip inline-flex items-center justify-center p-1.5"
                          style={{
                            backgroundColor: "var(--surface-secondary)",
                            color: "var(--text-muted)",
                          }}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      ))}
                    <span className="font-mono-code text-xs" style={{ color: "var(--text-muted)" }}>
                      {formatShortDate(msg.received_at)}
                    </span>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-highlight text-sm font-semibold">
                    {msg.title || "(No subject)"}
                  </h3>
                  <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {msg.sender_name}
                  </span>
                </div>

                {msg.ai_summary && (
                  <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {msg.ai_summary}
                  </p>
                )}

                {msg.deadline && (
                  <div
                    className="font-mono-code mt-2 inline-flex items-center gap-1.5 text-[11px]"
                    style={{ color: "var(--accent)" }}
                  >
                    <Calendar className="h-3 w-3" />
                    <span>Deadline: {msg.deadline}</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Slide-over Detail Drawer */}
      <AnimatePresence>
        {selectedMessage && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedMessage(null)}
              className="fixed inset-0 bg-black/60"
            />
            <motion.aside
              initial={{ x: "100%" }}
              animate={{ x: 0 }}
              exit={{ x: "100%" }}
              transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-full max-w-lg flex-col overflow-y-auto p-6"
              style={{
                backgroundColor: "var(--surface)",
                color: "var(--text-primary)",
                boxShadow: "-12px 0 32px var(--shadow)",
              }}
            >
              <div className="flex items-start justify-between gap-4 pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`luna-badge neu-chip ${getCategoryMeta(selectedMessage.category).badgeClass}`}>
                      {selectedMessage.category}
                    </span>
                    {selectedMessage.subcategory && (
                      <span className="luna-badge luna-badge-muted neu-chip">
                        {selectedMessage.subcategory}
                      </span>
                    )}
                  </div>
                  <h3 className="text-highlight font-editorial mt-3 text-xl font-medium">
                    {selectedMessage.title || "(No subject)"}
                  </h3>
                  <p className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                    {selectedMessage.sender_name}{" "}
                    {selectedMessage.sender_handle ? `<${selectedMessage.sender_handle}>` : ""}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {selectedMessage.platform === "gmail" &&
                    (getGmailMessageUrl(selectedMessage.external_id, connectedEmail) ? (
                      <a
                        href={getGmailMessageUrl(
                          selectedMessage.external_id,
                          connectedEmail
                        )}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="luna-focus neu-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium"
                        style={{
                          backgroundColor: "var(--primary)",
                          color: "#FFFFFF",
                        }}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Open in Gmail</span>
                      </a>
                    ) : (
                      <span
                        className="font-mono-code text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Save your Gmail email in Settings → Connected Accounts first.
                      </span>
                    ))}

                  <button
                    type="button"
                    onClick={() => setSelectedMessage(null)}
                    aria-label="Close message details"
                    className="luna-focus neu-button rounded-lg p-1.5"
                    style={{
                      color: "var(--text-secondary)",
                    }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-5 space-y-5 text-sm">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                    <Sparkles className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
                    <span>AI Summary</span>
                  </div>
                  <p className="mt-1.5 leading-relaxed">
                    {selectedMessage.ai_summary || "No summary recorded."}
                  </p>
                </div>

                <div className="luna-card-muted rounded-xl p-4">
                  <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                    Classification Reasoning
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {selectedMessage.reasoning || "No reasoning recorded."}
                  </p>

                  <div className="font-mono-code mt-4 grid grid-cols-2 gap-3 pt-3 text-xs">
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Confidence:</span>{" "}
                      <span>
                        {selectedMessage.confidence != null
                          ? `${Math.round(Number(selectedMessage.confidence) * 100)}%`
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Priority:</span>{" "}
                      <span>{selectedMessage.priority || "—"}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Action Required:</span>{" "}
                      <span>{selectedMessage.action_required ? "Yes" : "No"}</span>
                    </div>
                    <div>
                      <span style={{ color: "var(--text-muted)" }}>Deadline:</span>{" "}
                      <span>{selectedMessage.deadline || "None"}</span>
                    </div>
                  </div>
                </div>

                {selectedMessage.suggested_action && (
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                      Suggested Action
                    </div>
                    <p className="mt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                      {selectedMessage.suggested_action}
                    </p>
                  </div>
                )}

                {Array.isArray(selectedMessage.secondary_labels) &&
                  selectedMessage.secondary_labels.length > 0 && (
                    <div>
                      <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                        Multi-Labels
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {selectedMessage.secondary_labels.map((lbl) => (
                          <span key={lbl} className="luna-badge luna-badge-secondary neu-chip">
                            {lbl}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                {selectedMessage.snippet && (
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: "var(--text-muted)" }}>
                      Message Snippet
                    </div>
                    <p
                      className="neu-inset mt-1.5 rounded-lg p-3 text-xs leading-relaxed"
                      style={{
                        backgroundColor: "var(--surface-secondary)",
                        color: "var(--text-secondary)",
                      }}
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
