/**
 * The assistant on every signed-in page (ease-of-use audit 2026-12-16, E5).
 * AssistantButton sits in the page header; AssistantDock adds the Ctrl/⌘+K
 * shortcut and, while open, a panel with the same assistant as the
 * dashboard's ask bar (useVoiceAgent), told which page the user is on.
 * The hook only mounts while the panel is open, so pages don't pay for it.
 */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MessageCircle, Mic, Send, X } from "lucide-react";
import { useVoiceAgent } from "@/hooks/useVoiceAgent";
import { useAuthStore } from "@/store/authStore";
import { usePropertyStore } from "@/store/propertyStore";
import { useAssistantStore } from "@/store/assistantStore";
import { ApprovalCard } from "@/components/dashboardV3/ApprovalCard";
import { OptionsCard } from "@/components/dashboardV3/OptionsCard";
import { PlanReviewCard, planHomeAddress } from "@/components/dashboardV3/PlanReviewCard";
import { assistantHints } from "@homegentic/shared/capabilities";
import { AssistantExamples } from "./AssistantExamples";

const MONO = "'JetBrains Mono',monospace";
const BODY = "'Hanken Grotesk',sans-serif";
const HINT_MS = 6_000;

function shortcutLabel(): string {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K";
}

/** Opens the assistant. `compact` is the icon-only button for the phone header. */
export function AssistantButton({ compact = false }: { compact?: boolean }) {
  const openAssistant = useAssistantStore((s) => s.openAssistant);
  const label = `Ask the assistant (${shortcutLabel()})`;
  return (
    <button
      type="button"
      onClick={() => openAssistant()}
      aria-label={label}
      title={label}
      style={
        compact
          ? { background: "none", border: "none", cursor: "pointer", padding: "0.5rem", minWidth: 44, minHeight: 44 }
          : {
              flex: "none",
              display: "flex",
              alignItems: "center",
              gap: 6,
              height: 32,
              padding: "0 12px",
              borderRadius: 100,
              background: "var(--hg-blue-fill)",
              border: "1.5px solid var(--hg-blue-edge)",
              color: "var(--hg-blue-ink)",
              font: `600 12px/1 ${BODY}`,
              cursor: "pointer",
            }
      }
    >
      <MessageCircle size={compact ? 18 : 14} strokeWidth={2} aria-hidden="true" />
      {!compact && (
        <>
          Ask
          <span style={{ font: `500 9px/1 ${MONO}`, letterSpacing: ".08em" }}>{shortcutLabel()}</span>
        </>
      )}
    </button>
  );
}

/** The shortcut, and the panel while it's open. `pageLabel` names the page in the app's own words. */
export function AssistantDock({ pageLabel }: { pageLabel: string }) {
  const open = useAssistantStore((s) => s.open);
  const toggle = useAssistantStore((s) => s.toggle);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggle();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [toggle]);

  return open ? <AssistantPanel pageLabel={pageLabel} /> : null;
}

function AssistantPanel({ pageLabel }: { pageLabel: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile } = useAuthStore();
  const { properties } = usePropertyStore();
  const draft = useAssistantStore((s) => s.draft);
  const close = useAssistantStore((s) => s.close);

  const tab = new URLSearchParams(location.search).get("tab");
  const voice = useVoiceAgent({
    page: { path: location.pathname + location.search, label: `${pageLabel || "App"}${tab ? `, ${tab} tab` : ""}` },
  });

  const [query, setQuery] = useState(draft);
  const [showExamples, setShowExamples] = useState(false);
  const [hintIndex, setHintIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resetRef = useRef(voice.reset);
  resetRef.current = voice.reset;

  const role = profile?.role;
  const hints = assistantHints(role);

  // Closing the panel ends the conversation: a waiting card is cancelled and speech stops.
  useEffect(() => () => resetRef.current(), []);
  useEffect(() => {
    setQuery(draft);
    inputRef.current?.focus();
  }, [draft]);
  useEffect(() => {
    if (hints.length < 2) return;
    const t = setInterval(() => setHintIndex((i) => (i + 1) % hints.length), HINT_MS);
    return () => clearInterval(t);
  }, [hints.length]);

  const submit = () => {
    const q = query.trim();
    if (!q) return;
    setQuery("");
    setShowExamples(false);
    void voice.ask(q);
  };

  const busy = voice.state === "processing" && !voice.response;
  const hasAnswer = !!(voice.transcript || voice.response || voice.error);
  const hint = hints[hintIndex % Math.max(hints.length, 1)];

  return (
    <div
      role="dialog"
      aria-label="Assistant"
      className="hg-v3 hg-assistant-panel"
      data-theme="light"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
      style={{
        position: "fixed",
        right: 16,
        bottom: 16,
        zIndex: 900,
        width: "min(460px, calc(100vw - 32px))",
        maxHeight: "min(640px, calc(100vh - 96px))",
        display: "flex",
        flexDirection: "column",
        background: "var(--hg-bg)",
        border: "1.5px solid var(--hg-line-2)",
        borderRadius: 18,
        boxShadow: "0 18px 48px rgba(11,13,26,.18)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "12px 14px 10px 18px",
          borderBottom: "1px solid var(--hg-line)",
        }}
      >
        <span style={{ flex: 1, font: `500 10px/1 ${MONO}`, letterSpacing: ".14em", color: "var(--hg-ink-3)" }}>
          {voice.state === "listening" ? "LISTENING" : "ASSISTANT"}
        </span>
        <button
          type="button"
          onClick={() => setShowExamples((s) => !s)}
          aria-expanded={showExamples}
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            font: `600 12px/1 ${BODY}`,
            color: "var(--hg-blue-ink)",
            padding: "6px 4px",
          }}
        >
          What can I ask?
        </button>
        <button
          type="button"
          onClick={close}
          aria-label="Close the assistant"
          style={{
            width: 32,
            height: 32,
            borderRadius: 100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "none",
            border: "none",
            cursor: "pointer",
          }}
        >
          <X size={16} color="var(--hg-ink-3)" />
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "14px 18px" }}>
        {showExamples ? (
          <AssistantExamples
            role={role}
            onPick={(e) => {
              setQuery(e);
              setShowExamples(false);
              inputRef.current?.focus();
            }}
          />
        ) : (
          <>
            {!hasAnswer && !busy && (
              <div style={{ font: `400 13.5px/1.55 ${BODY}`, color: "var(--hg-ink-2)" }}>
                Ask a question or tell me what to do. I can see this page and your home's records, and I ask before
                changing anything.
              </div>
            )}
            {voice.transcript && (
              <div style={{ font: `600 13.5px/1.45 ${BODY}`, color: "var(--hg-ink-3)" }}>
                &ldquo;{voice.transcript}&rdquo;
              </div>
            )}
            {busy && (
              <div style={{ font: `400 13px/1.5 ${BODY}`, color: "var(--hg-ink-3)", marginTop: 8 }}>Thinking…</div>
            )}
            <div aria-live="polite">
              {voice.response && (
                <div style={{ font: `600 15px/1.45 ${BODY}`, color: "var(--hg-ink)", marginTop: 8 }}>
                  {voice.response}
                </div>
              )}
            </div>
            {voice.actionLink && voice.state !== "listening" && (
              <button
                type="button"
                onClick={() => {
                  navigate(voice.actionLink!.href);
                  close();
                }}
                style={{
                  marginTop: 12,
                  minHeight: 36,
                  padding: "0 16px",
                  borderRadius: 100,
                  background: "#2B34FF",
                  border: "none",
                  color: "#fff",
                  font: `600 12.5px/1 ${BODY}`,
                  cursor: "pointer",
                }}
              >
                {voice.actionLink.label}
              </button>
            )}
            {voice.comparison && voice.state !== "listening" && (
              <OptionsCard comparison={voice.comparison} onNextStep={(q) => void voice.ask(q)} />
            )}
            {voice.error && (
              <div role="alert" style={{ font: `400 13px/1.5 ${BODY}`, color: "var(--hg-bad)", marginTop: 8 }}>
                {voice.error}
              </div>
            )}
            {voice.pendingApproval && (
              <ApprovalCard
                key={`${voice.pendingApproval.tool}-${voice.pendingApproval.title}`}
                approval={voice.pendingApproval}
                canSpeak={voice.isSupported}
                onApprove={voice.approveAction}
                onDecline={voice.declineAction}
              />
            )}
            {voice.pendingPlan && (
              <PlanReviewCard
                key={voice.pendingPlan.title}
                plan={voice.pendingPlan}
                homeAddress={planHomeAddress(voice.pendingPlan, properties)}
                onApprove={voice.approvePlan}
                onDismiss={voice.dismissPlan}
              />
            )}
            {voice.pendingProposal && (
              <div style={{ marginTop: 14, font: `400 13px/1.5 ${BODY}`, color: "var(--hg-ink-2)" }}>
                Send this job to the homeowner? {voice.pendingProposal.serviceType} ·{" "}
                {voice.pendingProposal.propertyAddress}
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    onClick={voice.confirmProposal}
                    style={{
                      minHeight: 34,
                      padding: "0 14px",
                      borderRadius: 100,
                      background: "#2B34FF",
                      border: "none",
                      color: "#fff",
                      font: `600 12.5px/1 ${BODY}`,
                      cursor: "pointer",
                    }}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={voice.dismissProposal}
                    style={{
                      minHeight: 34,
                      padding: "0 14px",
                      borderRadius: 100,
                      background: "transparent",
                      border: "1.5px solid var(--hg-line-2)",
                      color: "var(--hg-ink-3)",
                      font: `600 12.5px/1 ${BODY}`,
                      cursor: "pointer",
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 10px 10px 16px",
          borderTop: "1px solid var(--hg-line)",
        }}
      >
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          aria-label="Ask the assistant"
          placeholder={hint ? `Try “${hint}”` : "Ask a question or say what to do"}
          style={{
            flex: 1,
            minWidth: 0,
            background: "transparent",
            border: "none",
            outline: "none",
            font: `400 14.5px/1.4 ${BODY}`,
            color: "var(--hg-ink)",
            padding: "8px 0",
          }}
        />
        {voice.isSupported && (
          <button
            type="button"
            onClick={() => (voice.state === "listening" ? voice.stopListening() : voice.startListening())}
            aria-label={voice.state === "listening" ? "Stop listening" : "Speak"}
            aria-pressed={voice.state === "listening"}
            style={{
              flex: "none",
              width: 40,
              height: 40,
              borderRadius: 100,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: voice.state === "listening" ? "#2B34FF" : "var(--hg-blue-fill)",
              border: "1.5px solid var(--hg-blue-edge)",
              cursor: "pointer",
            }}
          >
            <Mic size={16} color={voice.state === "listening" ? "#FCFCFD" : "var(--hg-blue-ink)"} />
          </button>
        )}
        <button
          type="button"
          onClick={submit}
          aria-label="Send"
          disabled={!query.trim()}
          style={{
            flex: "none",
            width: 40,
            height: 40,
            borderRadius: 100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#2B34FF",
            border: "none",
            cursor: query.trim() ? "pointer" : "default",
            opacity: query.trim() ? 1 : 0.5,
          }}
        >
          <Send size={15} color="#FCFCFD" />
        </button>
      </div>
    </div>
  );
}
