/**
 * "Your options": the home simulator's comparison (compare_options) under the
 * assistant's answer. Every figure is the one the tool returned, so the card
 * and what the assistant says can't disagree. The best option's next step
 * goes back to the assistant as a request, so it still asks before saving.
 */
import type { OptionsComparison } from "@/services/compareOptions";
import { formatDollars } from "@/utils/format";

const MONO = "'JetBrains Mono',monospace";
const BODY = "'Hanken Grotesk',sans-serif";

const money = formatDollars;

function nextStep(c: OptionsComparison): { label: string; request: string } {
  const sys = c.system.toLowerCase();
  const home = `at my home [ID: ${c.propertyId}]`;
  if (c.bestAction === "wait")
    return { label: "Schedule a check-up", request: `Schedule a ${sys} check-up next year ${home}` };
  const verb = c.bestAction === "repair" ? "repair" : "replace";
  return { label: `Get quotes to ${verb} it`, request: `Open a quote request to ${verb} the ${sys} ${home}` };
}

export function OptionsCard({
  comparison: c,
  onNextStep,
}: {
  comparison: OptionsComparison;
  /** Sends the best option's next step to the assistant. */
  onNextStep: (request: string) => void;
}) {
  const titleId = "options-card-title";
  const step = nextStep(c);

  return (
    <section
      aria-labelledby={titleId}
      style={{
        marginTop: 18,
        border: "1px solid var(--hg-line)",
        background: "var(--hg-bg)",
        borderRadius: 14,
        padding: "13px 15px",
      }}
    >
      <div
        style={{
          font: `500 9px/1 ${MONO}`,
          letterSpacing: ".14em",
          color: "var(--hg-muted)",
          textTransform: "uppercase",
        }}
      >
        Your options
      </div>
      <div id={titleId} style={{ font: `700 15px/1.35 ${BODY}`, color: "var(--hg-ink)", marginTop: 8 }}>
        {c.system}: your options over {c.horizonYears} year{c.horizonYears === 1 ? "" : "s"}
      </div>

      <ul style={{ listStyle: "none", margin: "10px 0 0", padding: 0, display: "grid", gap: 8 }}>
        {c.options.map((o) => (
          <li
            key={o.label}
            style={{
              border: o.best ? "1.5px solid var(--hg-blue)" : "1px solid var(--hg-line)",
              background: o.best ? "var(--hg-blue-fill)" : "transparent",
              borderRadius: 10,
              padding: "9px 12px",
              display: "flex",
              alignItems: "baseline",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ flex: "1 1 160px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ font: `700 13.5px/1.35 ${BODY}`, color: "var(--hg-ink)" }}>{o.label}</span>
                {o.best && (
                  <span
                    style={{
                      font: `600 9px/1 ${MONO}`,
                      letterSpacing: ".1em",
                      textTransform: "uppercase",
                      background: "var(--hg-yel)",
                      color: "#0B0D1A",
                      borderRadius: 100,
                      padding: "4px 8px",
                    }}
                  >
                    Best
                  </span>
                )}
              </div>
              <div style={{ font: `400 12px/1.5 ${BODY}`, color: "var(--hg-ink-3)", marginTop: 2 }}>
                {o.breakdownChancePct}% chance of a breakdown
                {o.scorePoints > 0 ? ` · +${o.scorePoints} score` : ""}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ font: `700 16px/1.2 ${BODY}`, color: "var(--hg-ink)" }}>{money(o.likelyDollars)}</div>
              <div style={{ font: `400 11px/1.4 ${BODY}`, color: "var(--hg-ink-3)" }}>
                {o.lowDollars === o.highDollars
                  ? `8 in 10 futures: ${money(o.lowDollars)}`
                  : `8 in 10 futures: ${money(o.lowDollars)}–${money(o.highDollars)}`}
              </div>
            </div>
          </li>
        ))}
      </ul>

      <div style={{ font: `600 13px/1.5 ${BODY}`, color: "var(--hg-ink-2)", marginTop: 10 }}>{c.why}</div>

      <details style={{ marginTop: 8 }}>
        <summary
          style={{ font: `500 11px/1.4 ${MONO}`, letterSpacing: ".06em", color: "var(--hg-muted)", cursor: "pointer" }}
        >
          How this was worked out
        </summary>
        {c.assumptions.map((a) => (
          <p key={a} style={{ margin: "6px 0 0", font: `400 12px/1.55 ${BODY}`, color: "var(--hg-ink-3)" }}>
            {a}
          </p>
        ))}
      </details>

      <button
        type="button"
        onClick={() => onNextStep(step.request)}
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
        {step.label}
      </button>
    </section>
  );
}
