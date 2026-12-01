/**
 * /contractor/jobber — a contractor's completed Jobber jobs, each sent to the homeowner as a job proposal
 * (services/jobber.ts). Jobber also returns here after its sign-in, with ?code&state or ?error.
 */
import { useCallback, useEffect, useState } from "react";
import { SERVICE_TYPE_LABELS, serviceTypeLabel } from "@homegentic/shared/serviceTypes";
import { Layout } from "@/components/Layout";
import { PageHead } from "@/components/PageHead";
import { contractorService } from "@/services/contractor";
import { proposeJob } from "@/services/contractorJobProposal";
import {
  disconnectJobber,
  finishJobberConnect,
  getJobberJobs,
  jobberProposal,
  startJobberConnect,
  type JobberJobs,
} from "@/services/jobber";
import { formatCentsExact } from "@/utils/format";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";

type Sent = { kind: "sending" } | { kind: "sent" } | { kind: "duplicate" } | { kind: "failed"; message: string };

const UI = {
  wrap: { maxWidth: 760, margin: "0 auto", padding: "2rem 1.25rem", fontFamily: V2_FONTS.body },
  h1: {
    fontFamily: V2_FONTS.display,
    fontWeight: 800,
    fontSize: "1.75rem",
    color: V2_COLORS.ink,
    margin: "0 0 0.5rem",
  },
  p: { fontSize: "0.9375rem", color: V2_COLORS.ink, lineHeight: 1.6, margin: "0 0 1rem" },
  muted: { fontSize: "0.8125rem", color: V2_COLORS.muted },
  error: { fontSize: "0.9375rem", color: "#C23F1F", lineHeight: 1.5, margin: "0 0 1rem" },
  primary: {
    fontFamily: V2_FONTS.body,
    fontWeight: 600,
    fontSize: "0.9375rem",
    color: V2_COLORS.paper,
    background: V2_COLORS.ink,
    border: "none",
    borderRadius: V2_RADIUS.pill,
    padding: "0.65rem 1.25rem",
    minHeight: 44,
    cursor: "pointer",
  },
  secondary: {
    fontFamily: V2_FONTS.body,
    fontWeight: 600,
    fontSize: "0.875rem",
    color: V2_COLORS.ink,
    background: "transparent",
    border: `1px solid ${V2_COLORS.border}`,
    borderRadius: V2_RADIUS.pill,
    padding: "0.5rem 1rem",
    minHeight: 40,
    cursor: "pointer",
  },
  row: {
    border: `1px solid ${V2_COLORS.border}`,
    borderRadius: V2_RADIUS.sm,
    padding: "0.875rem 1rem",
    marginBottom: "0.625rem",
    display: "flex",
    flexWrap: "wrap" as const,
    alignItems: "center",
    gap: "0.75rem",
    justifyContent: "space-between",
  },
};

export default function JobberImportPage() {
  const [data, setData] = useState<JobberJobs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [contractor, setContractor] = useState<{ name: string; trade: string }>({ name: "", trade: "" });
  const [trades, setTrades] = useState<Record<string, string>>({});
  const [sent, setSent] = useState<Record<string, Sent>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await getJobberJobs());
    } catch {
      setError("Couldn't reach Jobber. Try again in a minute.");
      setData({ available: true, connected: false, jobs: [] });
    }
  }, []);

  useEffect(() => {
    contractorService
      .getMyProfile()
      .then(
        (p) => p && setContractor({ name: p.name, trade: p.specialties[0] ? serviceTypeLabel(p.specialties[0]) : "" }),
      )
      .catch(() => {});
    (async () => {
      const q = new URLSearchParams(window.location.search);
      if (q.has("code") || q.has("error")) {
        window.history.replaceState(null, "", window.location.pathname);
        const code = q.get("code");
        const state = q.get("state");
        if (code && state) {
          try {
            await finishJobberConnect(code, state);
          } catch {
            setError("Jobber didn't connect. Try again.");
          }
        } else {
          setError("Jobber didn't connect. Try again.");
        }
      }
      await load();
    })();
  }, [load]);

  async function connect() {
    setBusy(true);
    try {
      window.location.href = await startJobberConnect();
    } catch {
      setError("Couldn't start connecting to Jobber. Try again.");
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      await disconnectJobber();
      setData((d) => (d ? { ...d, connected: false, jobs: [] } : d));
    } catch {
      setError("Couldn't disconnect Jobber. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function send(jobId: string) {
    const job = data?.jobs.find((j) => j.id === jobId);
    if (!job) return;
    setSent((s) => ({ ...s, [jobId]: { kind: "sending" } }));
    const trade = trades[jobId] || contractor.trade || "Other";
    const r = await proposeJob(jobberProposal(job, trade, contractor.name));
    const next: Sent = r.success
      ? { kind: "sent" }
      : r.duplicate
        ? { kind: "duplicate" }
        : { kind: "failed", message: r.error ?? "Couldn't send it. Try again." };
    setSent((s) => ({ ...s, [jobId]: next }));
  }

  return (
    <Layout>
      <PageHead>
        <title>Import from Jobber — HomeGentic</title>
      </PageHead>
      <div style={UI.wrap}>
        <h1 style={UI.h1}>Import jobs from Jobber</h1>
        <p style={UI.p}>
          Send jobs you've finished in Jobber to the homeowner. Each one joins the home's record once the homeowner
          approves it. HomeGentic only reads your Jobber jobs; it never changes anything there.
        </p>
        {error && (
          <p role="alert" style={UI.error}>
            {error}
          </p>
        )}

        {!data ? (
          <p style={UI.muted}>Loading…</p>
        ) : !data.available ? (
          <p style={UI.p}>Jobber import isn't switched on yet.</p>
        ) : !data.connected ? (
          <button type="button" onClick={connect} disabled={busy} style={{ ...UI.primary, opacity: busy ? 0.6 : 1 }}>
            Connect Jobber
          </button>
        ) : (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "0 0 1rem" }}>
              <span style={UI.muted}>Completed jobs in Jobber, newest first</span>
              <button type="button" onClick={disconnect} disabled={busy} style={UI.secondary}>
                Disconnect Jobber
              </button>
            </div>
            {data.jobs.length === 0 && <p style={UI.p}>No completed jobs in Jobber yet.</p>}
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {data.jobs.map((j) => {
                const s = sent[j.id];
                const title = j.title || `Jobber job #${j.jobNumber}`;
                return (
                  <li key={j.id} style={UI.row}>
                    <div style={{ flex: "1 1 260px" }}>
                      <div style={{ fontWeight: 700, color: V2_COLORS.ink }}>{title}</div>
                      <div style={UI.muted}>
                        {j.address || "No address in Jobber"} · {new Date(j.completedAt).toLocaleDateString()} ·{" "}
                        <span>{formatCentsExact(j.totalCents)}</span>
                      </div>
                      {s?.kind === "sent" && (
                        <div style={{ ...UI.muted, color: V2_COLORS.ink }}>
                          Sent. It joins the home's record once the homeowner approves it.
                        </div>
                      )}
                      {s?.kind === "duplicate" && (
                        <div style={UI.muted}>This home already has this job on its record, so it wasn't sent.</div>
                      )}
                      {s?.kind === "failed" && <div style={{ ...UI.muted, color: "#C23F1F" }}>{s.message}</div>}
                    </div>
                    {s?.kind !== "sent" && s?.kind !== "duplicate" && (
                      <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
                        <select
                          aria-label={`Trade for ${title}`}
                          value={trades[j.id] || contractor.trade || "Other"}
                          onChange={(e) => setTrades((t) => ({ ...t, [j.id]: e.target.value }))}
                          style={{ minHeight: 40, borderRadius: V2_RADIUS.sm, border: `1px solid ${V2_COLORS.border}` }}
                        >
                          {SERVICE_TYPE_LABELS.map((l) => (
                            <option key={l} value={l}>
                              {l}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          aria-label={`Send ${title} to the homeowner`}
                          disabled={s?.kind === "sending"}
                          onClick={() => send(j.id)}
                          style={{ ...UI.primary, opacity: s?.kind === "sending" ? 0.6 : 1 }}
                        >
                          {s?.kind === "sending" ? "Sending…" : "Send to homeowner"}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Layout>
  );
}
