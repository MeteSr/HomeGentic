/**
 * "What can I ask?": example requests for each area, from the capability
 * catalogue, and what only the user can do there (the assistant links to
 * those pages). Picking an example puts it in the box; it isn't sent.
 */
import { assistantExamples } from "@homegentic/shared/capabilities";

const MONO = "'JetBrains Mono',monospace";
const BODY = "'Hanken Grotesk',sans-serif";

export function AssistantExamples({ role, onPick }: { role?: string; onPick: (example: string) => void }) {
  const groups = assistantExamples(role);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {groups.map((g) => (
        <div key={g.label}>
          <div
            style={{
              font: `500 9px/1.3 ${MONO}`,
              letterSpacing: ".12em",
              textTransform: "uppercase",
              color: "var(--hg-ink-3)",
            }}
          >
            {g.label}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {g.examples.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => onPick(e)}
                style={{
                  minHeight: 30,
                  padding: "4px 11px",
                  borderRadius: 100,
                  background: "var(--hg-fill)",
                  border: "1.5px solid var(--hg-line-2)",
                  font: `600 12px/1.3 ${BODY}`,
                  color: "var(--hg-ink-2)",
                  cursor: "pointer",
                  textAlign: "left",
                }}
              >
                {e}
              </button>
            ))}
          </div>
          {g.appOnly.length > 0 && (
            <div style={{ font: `400 12px/1.45 ${BODY}`, color: "var(--hg-ink-3)", marginTop: 6 }}>
              You do these in the app, and the assistant can open the page: {g.appOnly.join("; ")}.
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
