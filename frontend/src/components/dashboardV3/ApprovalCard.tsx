/**
 * The approval card for one change the assistant wants to make (ease-of-use
 * audit 2026-12-16, E3). It replaces the browser pop-up that showed the raw
 * tool input: plain fields, what will happen, Approve and Cancel. Everyday
 * changes can also be answered with a typed or spoken yes or no; money, bids,
 * signatures and sharing need a tap on Approve (VOICE_APPROVABLE_TOOLS).
 */
import type { PendingApproval } from "@/hooks/useVoiceAgent";

const MONO = "'JetBrains Mono',monospace";
const BODY = "'Hanken Grotesk',sans-serif";

export function ApprovalCard({
  approval,
  canSpeak,
  onApprove,
  onDecline,
}: {
  approval: PendingApproval;
  /** True when the browser can hear speech, so the hint offers saying yes or no. */
  canSpeak: boolean;
  onApprove: () => void;
  onDecline: () => void;
}) {
  const titleId = `approval-${approval.tool}-title`;
  const hint = approval.tapOnly
    ? "This change needs a tap on Approve."
    : `Or ${canSpeak ? "say or type" : "type"} yes or no.`;

  return (
    <section
      aria-labelledby={titleId}
      style={{
        marginTop: 18,
        border: "1px solid var(--hg-blue-edge)",
        background: "var(--hg-blue-fill)",
        borderRadius: 14,
        padding: "13px 15px",
      }}
    >
      <div
        style={{
          font: `500 9px/1 ${MONO}`,
          letterSpacing: ".14em",
          color: "var(--hg-blue-ink)",
          textTransform: "uppercase",
        }}
      >
        Needs your OK
      </div>
      <div id={titleId} style={{ font: `700 15px/1.35 ${BODY}`, color: "var(--hg-ink)", marginTop: 8 }}>
        {approval.title}
      </div>
      {approval.warning && (
        <div role="alert" style={{ font: `600 12.5px/1.5 ${BODY}`, color: "var(--hg-bad)", marginTop: 4 }}>
          {approval.warning}
        </div>
      )}

      {approval.fields.length > 0 && (
        <dl style={{ margin: "10px 0 0", padding: 0 }}>
          {approval.fields.map((f, i) => (
            <div
              key={`${f.label}-${i}`}
              style={{ display: "flex", gap: 12, padding: "7px 0", borderTop: "1px solid var(--hg-line)" }}
            >
              <dt style={{ flex: "none", width: 130, font: `500 12.5px/1.45 ${BODY}`, color: "var(--hg-ink-3)" }}>
                {f.label}
              </dt>
              <dd
                style={{
                  flex: 1,
                  minWidth: 0,
                  margin: 0,
                  font: `600 13px/1.45 ${BODY}`,
                  color: "var(--hg-ink)",
                  overflowWrap: "anywhere",
                }}
              >
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div style={{ font: `400 12px/1.45 ${BODY}`, color: "var(--hg-ink-3)", marginTop: 8 }}>{approval.note}</div>

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={onApprove}
          style={{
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
          Approve
        </button>
        <button
          type="button"
          onClick={onDecline}
          style={{
            minHeight: 36,
            padding: "0 16px",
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
        <span style={{ font: `400 12px/1.45 ${BODY}`, color: "var(--hg-ink-3)" }}>{hint}</span>
      </div>
    </section>
  );
}
