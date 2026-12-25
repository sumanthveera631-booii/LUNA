import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  MessageSquare,
  Phone,
  RefreshCw,
  Shield,
  X,
} from "lucide-react";
import { apiRequest } from "../lib/api.js";
import { useOverlayEffects } from "./ui/OverlayModal.jsx";

export function TelegramAuthModal({
  open,
  reconnectProfile = null,
  onClose,
  onAuthenticated,
}) {
  const [step, setStep] = useState("phone"); // phone | code | password | success
  const [flowId, setFlowId] = useState("");
  const [phone, setPhone] = useState("");
  const [maskedPhone, setMaskedPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [resendSeconds, setResendSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connectedResult, setConnectedResult] = useState(null);

  const panelRef = useRef(null);
  const phoneInputRef = useRef(null);
  const codeInputRef = useRef(null);
  const passwordInputRef = useRef(null);

  const activeFocusRef =
    step === "phone"
      ? phoneInputRef
      : step === "code"
        ? codeInputRef
        : step === "password"
          ? passwordInputRef
          : null;

  const cancelFlowSilent = async (targetFlowId) => {
    if (!targetFlowId) return;
    try {
      await apiRequest("/api/telegram/auth/cancel", {
        method: "POST",
        body: JSON.stringify({ flow_id: targetFlowId }),
      });
    } catch {
      // Best-effort cleanup on close/cancel.
    }
  };

  const resetLocalState = () => {
    setStep("phone");
    setFlowId("");
    setPhone("");
    setMaskedPhone("");
    setCode("");
    setPassword("");
    setResendSeconds(0);
    setBusy(false);
    setError("");
    setConnectedResult(null);
  };

  const handleClose = async () => {
    if (busy) return;
    const activeFlow = flowId;
    const currentStep = step;
    resetLocalState();
    if (activeFlow && currentStep !== "success") {
      await cancelFlowSilent(activeFlow);
    }
    onClose?.();
  };

  useOverlayEffects({
    open,
    onClose: handleClose,
    containerRef: panelRef,
    initialFocusRef: activeFocusRef,
  });

  useEffect(() => {
    if (!open) {
      resetLocalState();
    }
  }, [open]);

  useEffect(() => {
    if (!open || resendSeconds <= 0) return undefined;
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [open, resendSeconds]);

  const handleStart = async (e) => {
    e.preventDefault();
    if (!phone.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("/api/telegram/auth/start", {
        method: "POST",
        body: JSON.stringify({
          phone: phone.trim(),
          reconnect_account_key: reconnectProfile?.account_key || null,
        }),
      });
      setFlowId(res.flow_id);
      setMaskedPhone(res.masked_phone || "");
      setCode("");
      setResendSeconds(Number(res.resend_after ?? 30));
      setStep("code");
    } catch (err) {
      setError(err.message || "Could not start Telegram sign-in.");
    } finally {
      setBusy(false);
    }
  };

  const handleResend = async () => {
    if (!flowId || resendSeconds > 0 || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("/api/telegram/auth/resend", {
        method: "POST",
        body: JSON.stringify({ flow_id: flowId }),
      });
      setResendSeconds(Number(res.resend_after ?? 30));
    } catch (err) {
      setError(err.message || "Could not resend login code.");
    } finally {
      setBusy(false);
    }
  };

  const handleChangeNumber = async () => {
    if (busy) return;
    const oldFlow = flowId;
    setFlowId("");
    setCode("");
    setPassword("");
    setMaskedPhone("");
    setResendSeconds(0);
    setError("");
    setStep("phone");
    await cancelFlowSilent(oldFlow);
  };

  const finishSuccess = async (res) => {
    setCode("");
    setPassword("");
    setPhone("");
    setFlowId("");
    setConnectedResult(res);
    setStep("success");
    await onAuthenticated?.(res);
  };

  const handleVerifyCode = async (e) => {
    e.preventDefault();
    if (!flowId || !code.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("/api/telegram/auth/verify-code", {
        method: "POST",
        body: JSON.stringify({ flow_id: flowId, code: code.trim() }),
      });
      setCode("");
      if (res.step === "password") {
        setStep("password");
      } else {
        await finishSuccess(res);
      }
    } catch (err) {
      setError(err.message || "Code verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyPassword = async (e) => {
    e.preventDefault();
    if (!flowId || !password || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiRequest("/api/telegram/auth/verify-password", {
        method: "POST",
        body: JSON.stringify({ flow_id: flowId, password }),
      });
      await finishSuccess(res);
    } catch (err) {
      setError(err.message || "Two-step verification failed.");
    } finally {
      setBusy(false);
    }
  };

  const isReconnect = Boolean(reconnectProfile);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={handleClose}
            className="fixed inset-0"
            style={{ backgroundColor: "var(--scrim)" }}
          />

          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="luna-tg-auth-title"
            tabIndex={-1}
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className="luna-surface-elevated relative z-10 flex h-[100dvh] w-full flex-col justify-between overflow-y-auto rounded-none p-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:h-auto sm:max-w-md sm:rounded-2xl sm:p-6"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span
                    className="neu-chip inline-flex h-9 w-9 shrink-0 items-center justify-center"
                    style={{
                      backgroundColor: "var(--surface-tertiary)",
                      color: "var(--accent)",
                    }}
                  >
                    <MessageSquare className="h-4 w-4" />
                  </span>
                  <div>
                    <h3 id="luna-tg-auth-title" className="text-base font-bold">
                      {isReconnect
                        ? "Reconnect Telegram account"
                        : "Add Telegram account"}
                    </h3>
                    {reconnectProfile && (
                      <p
                        className="text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {reconnectProfile.display_name || reconnectProfile.account_key}
                      </p>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={handleClose}
                  aria-label="Close Telegram sign-in"
                  className="luna-focus neu-button tap-target inline-flex items-center justify-center rounded-full p-2"
                  style={{
                    backgroundColor: "var(--surface-secondary)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {error && (
                <div
                  className="neu-inset mt-4 flex items-start gap-2 p-3 text-xs"
                  style={{
                    backgroundColor: "var(--surface-tertiary)",
                    color: "var(--text-primary)",
                  }}
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0"
                    style={{ color: "var(--accent)" }}
                  />
                  <span>{error}</span>
                </div>
              )}

              {/* Step 1: Phone Number */}
              {step === "phone" && (
                <form onSubmit={handleStart} className="mt-5 space-y-4">
                  <div>
                    <label
                      htmlFor="tg-auth-phone"
                      className="flex items-center gap-1.5 text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Phone className="h-3.5 w-3.5" />
                      <span>Phone number (with country code)</span>
                    </label>
                    <input
                      ref={phoneInputRef}
                      id="tg-auth-phone"
                      type="tel"
                      autoComplete="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+1 415 555 0123"
                      className="luna-focus neu-inset font-mono-code tap-target mt-2 w-full px-3.5 py-2.5 text-base md:text-sm"
                      style={{ backgroundColor: "var(--surface)" }}
                    />
                    <p
                      className="mt-2 text-xs leading-relaxed"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Include the leading + and country code. LUNA will send a sign-in request through Telegram.
                    </p>
                  </div>

                  <div className="neu-inset flex items-start gap-2 p-3 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    <Shield className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    <span>
                      Local-only endpoint: codes and passwords are never saved in browser storage or logs.
                    </span>
                  </div>

                  <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleClose}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary w-full sm:w-auto"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !phone.trim()}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-primary w-full sm:w-auto disabled:opacity-50"
                    >
                      {busy ? "Sending code..." : "Send code"}
                    </button>
                  </div>
                </form>
              )}

              {/* Step 2: Login Code */}
              {step === "code" && (
                <form onSubmit={handleVerifyCode} className="mt-5 space-y-4">
                  <div
                    className="neu-inset p-3 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Code sent for{" "}
                    <span className="font-mono-code font-semibold">
                      {maskedPhone || "your number"}
                    </span>
                    . Check your <strong>Telegram app</strong> — login codes usually arrive inside Telegram first rather than by SMS.
                  </div>

                  <div>
                    <label
                      htmlFor="tg-auth-code"
                      className="block text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      Login code
                    </label>
                    <input
                      ref={codeInputRef}
                      id="tg-auth-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="12345"
                      className="luna-focus neu-inset font-mono-code tap-target mt-2 w-full px-3.5 py-2.5 text-base md:text-sm"
                      style={{ backgroundColor: "var(--surface)" }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleChangeNumber}
                      className="luna-focus neu-chip inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
                      style={{
                        backgroundColor: "var(--surface-secondary)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <ArrowLeft className="h-3 w-3" />
                      <span>Change number</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy || resendSeconds > 0}
                      onClick={handleResend}
                      className="luna-focus neu-chip inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold disabled:opacity-50"
                      style={{
                        backgroundColor: "var(--surface-secondary)",
                        color: "var(--accent)",
                      }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>
                        {resendSeconds > 0
                          ? `Resend in ${resendSeconds}s`
                          : "Resend code"}
                      </span>
                    </button>
                  </div>

                  <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleClose}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary w-full sm:w-auto"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !code.trim()}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-primary w-full sm:w-auto disabled:opacity-50"
                    >
                      {busy ? "Verifying..." : "Verify code"}
                    </button>
                  </div>
                </form>
              )}

              {/* Step 3: 2FA Password */}
              {step === "password" && (
                <form onSubmit={handleVerifyPassword} className="mt-5 space-y-4">
                  <div
                    className="neu-inset p-3 text-xs leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Two-step verification is enabled on this Telegram account. Enter your cloud password to continue.
                  </div>

                  <div>
                    <label
                      htmlFor="tg-auth-password"
                      className="flex items-center gap-1.5 text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>Two-step verification password</span>
                    </label>
                    <input
                      ref={passwordInputRef}
                      id="tg-auth-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="luna-focus neu-inset tap-target mt-2 w-full px-3.5 py-2.5 text-base md:text-sm"
                      style={{ backgroundColor: "var(--surface)" }}
                    />
                  </div>

                  <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleChangeNumber}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-secondary w-full sm:w-auto"
                    >
                      Start over
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !password}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-primary w-full sm:w-auto disabled:opacity-50"
                    >
                      {busy ? "Signing in..." : "Verify password"}
                    </button>
                  </div>
                </form>
              )}

              {/* Step 4: Success */}
              {step === "success" && (
                <div className="mt-5 space-y-4">
                  <div className="neu-inset flex items-start gap-3 p-4">
                    <CheckCircle2
                      className="mt-0.5 h-5 w-5 shrink-0"
                      style={{ color: "var(--accent)" }}
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-bold">
                        {connectedResult?.display_name || "Telegram connected"}
                      </div>
                      <div
                        className="font-mono-code text-xs"
                        style={{ color: "var(--text-muted)" }}
                      >
                        ID: {connectedResult?.account_key}
                      </div>
                      <p
                        className="text-xs"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        Account is now active and syncing dialogs in the background.
                      </p>
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        resetLocalState();
                        onClose?.();
                      }}
                      className="luna-focus neu-button tap-target luna-btn luna-btn-primary w-full sm:w-auto"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
