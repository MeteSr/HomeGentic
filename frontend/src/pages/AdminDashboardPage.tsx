import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { SuccessionReviewTab } from "@/components/admin/SuccessionReviewTab";
import { Layout } from "@/components/Layout";
import { propertyService, Property, VerificationLevel, SubscriptionTier } from "@/services/property";
import { monitoringService, CanisterMetrics, CycleLevelResult, runwayDays, cyclesToUsd } from "@/services/monitoringService";
import { feeService, type ReferralFee, type ReferralFeeStatus } from "@/services/fee";
import { referralService } from "@/services/referralService";
import { paymentService } from "@/services/payment";
import { contractorService, ContractorProfile } from "@/services/contractor";
import { useAuthStore } from "@/store/authStore";
import { Shield, CheckCircle, XCircle, RefreshCw, AlertTriangle, DollarSign } from "lucide-react";
import toast from "react-hot-toast";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { errorMessage } from "@/services/candid";
import { formatCentsExact } from "@/utils/format";

const UI = {
  ink:      V2_COLORS.ink,
  paper:    V2_COLORS.paper,
  rule:     V2_COLORS.border,
  rust:     V2_COLORS.blue,
  inkLight: V2_COLORS.muted,
  sage:     V2_COLORS.blue,
  serif:    V2_FONTS.display,
  mono:     V2_FONTS.body,
};

type Tab = "verifications" | "successors" | "contractors" | "tiers" | "cycles" | "referrals";
// Basic/Premium are grandfathered-only — not offered here so admin grants
// don't create new holders of a retired tier. Pro is the single homeowner plan.
const TIERS: SubscriptionTier[] = ["Pro", "ContractorFree", "ContractorPro"];

// ─── 13.6.3: Cycles burn rate dashboard ──────────────────────────────────────

const RUNWAY_WARN_DAYS  = 30;   // orange alert
const RUNWAY_CRIT_DAYS  = 7;    // red alert

function runwayColor(days: number | null): string {
  if (days === null) return UI.inkLight;
  if (days < RUNWAY_CRIT_DAYS)  return UI.rust;
  if (days < RUNWAY_WARN_DAYS)  return "#d97706";
  return "#16a34a";
}

function formatCycles(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (n >= 1e9)  return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6)  return `${(n / 1e6).toFixed(1)}M`;
  return `${n}`;
}

function statusDot(status: string): { color: string; label: string } {
  switch (status) {
    case "critical": return { color: "#dc2626", label: "Critical" };
    case "warning":  return { color: "#d97706", label: "Warning"  };
    case "ok":       return { color: "#16a34a", label: "OK"       };
    default:         return { color: UI.inkLight, label: "Unknown"  };
  }
}

function CyclesDashboard() {
  const [metrics,   setMetrics]   = useState<CanisterMetrics[] | null>(null);
  const [levels,    setLevels]    = useState<CycleLevelResult[] | null>(null);
  const [loading,   setLoading]   = useState(false);
  const [polling,   setPolling]   = useState(false);
  const [critCount, setCritCount] = useState(0);

  const load = async () => {
    setLoading(true);
    try {
      const [all, mon] = await Promise.all([
        monitoringService.getAllCanisterMetrics(),
        monitoringService.getMetrics(),
      ]);
      setMetrics(all);
      setCritCount(mon.criticalAlerts);
    } catch {
      toast.error("Failed to load monitoring data");
    } finally {
      setLoading(false);
    }
  };

  const pollCycleLevels = async () => {
    setPolling(true);
    try {
      const results = await monitoringService.checkCycleLevels();
      setLevels(results);
    } catch {
      toast.error("Failed to poll cycle levels");
    } finally {
      setPolling(false);
    }
  };

  useEffect(() => { load(); pollCycleLevels(); }, []);

  if (loading || !metrics) {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}>
        <div className="spinner-lg" />
      </div>
    );
  }

  const totalBalance = metrics.reduce((s, m) => s + m.cyclesBalance, 0);
  const totalBurn    = metrics.reduce((s, m) => s + m.cyclesBurned,  0);
  const minRunway    = metrics
    .map((m) => runwayDays(m.cyclesBalance, m.cyclesBurned))
    .filter((d): d is number => d !== null)
    .reduce((min, d) => Math.min(min, d), Infinity);

  const atRisk = metrics.filter((m) => {
    const d = runwayDays(m.cyclesBalance, m.cyclesBurned);
    return d !== null && d < RUNWAY_WARN_DAYS;
  });

  const criticalLevels = levels?.filter((l) => l.status === "critical") ?? [];
  const warningLevels  = levels?.filter((l) => l.status === "warning")  ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>

      {/* Summary cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "1rem" }}>
        {[
          { label: "Total Balance",     value: formatCycles(totalBalance),             sub: `$${cyclesToUsd(totalBalance).toFixed(2)} USD` },
          { label: "Daily Burn (est.)", value: formatCycles(totalBurn),                sub: `$${cyclesToUsd(totalBurn).toFixed(4)}/day` },
          { label: "Min Runway",        value: isFinite(minRunway) ? `${Math.floor(minRunway)}d` : "—", sub: minRunway < RUNWAY_WARN_DAYS ? "⚠ Top-up needed" : "Safe" },
          { label: "Critical Alerts",   value: String(critCount),                       sub: critCount > 0 ? "Review alerts" : "All clear" },
        ].map((c) => (
          <div key={c.label} style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, padding: "0.875rem 1.25rem" }}>
            <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>{c.label}</p>
            <p style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "1.4rem", lineHeight: 1, color: UI.ink }}>{c.value}</p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.25rem" }}>{c.sub}</p>
          </div>
        ))}
      </div>

      {/* At-risk banner */}
      {atRisk.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", padding: "0.875rem 1.25rem", border: `1px solid #d97706`, background: "#fffbeb" }}>
          <AlertTriangle size={16} color="#d97706" />
          <span style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: "#92400e" }}>
            {atRisk.length} canister{atRisk.length > 1 ? "s" : ""} below {RUNWAY_WARN_DAYS}-day runway — top up cycles soon.
          </span>
        </div>
      )}

      {/* ── Cycle Health Panel (issue #55) ── */}
      <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper }}>
        <div style={{ padding: "0.875rem 1.25rem", borderBottom: `1px solid ${UI.rule}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
              Cycle Health
            </span>
            {levels && (
              <span style={{ marginLeft: "0.75rem", fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight }}>
                {criticalLevels.length > 0 && <span style={{ color: "#dc2626" }}>{criticalLevels.length} critical </span>}
                {warningLevels.length  > 0 && <span style={{ color: "#d97706" }}>{warningLevels.length} warning </span>}
                {criticalLevels.length === 0 && warningLevels.length === 0 && <span style={{ color: "#16a34a" }}>all OK</span>}
              </span>
            )}
          </div>
          <button
            onClick={pollCycleLevels}
            disabled={polling}
            style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.375rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", color: UI.inkLight }}
          >
            <RefreshCw size={11} />
            {polling ? "Polling…" : "Poll Now"}
          </button>
        </div>

        {levels ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: "0", borderTop: `1px solid ${UI.rule}` }}>
            {levels
              .slice()
              .sort((a, b) => {
                const rank = (s: string) => s === "critical" ? 0 : s === "warning" ? 1 : s === "unknown" ? 3 : 2;
                return rank(a.status) - rank(b.status);
              })
              .map((l) => {
                const dot = statusDot(l.status);
                return (
                  <div
                    key={l.id}
                    style={{
                      padding: "0.75rem 1rem",
                      borderRight: `1px solid ${UI.rule}`,
                      borderBottom: `1px solid ${UI.rule}`,
                      background: l.status === "critical" ? "#fff1f2" : l.status === "warning" ? "#fffbeb" : "transparent",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "0.375rem", marginBottom: "0.25rem" }}>
                      <span style={{ width: 7, height: 7, borderRadius: "50%", background: dot.color, display: "inline-block", flexShrink: 0 }} />
                      <span style={{ fontFamily: UI.mono, fontSize: "0.65rem", fontWeight: 600, color: UI.ink }}>{l.name}</span>
                    </div>
                    <div style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: dot.color, fontWeight: 600 }}>{dot.label}</div>
                    <div style={{ fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight, marginTop: "0.125rem" }}>
                      {l.cycles > 0 ? formatCycles(l.cycles) : "—"}
                      {l.fromCache && <span title="Cached — not a controller"> *</span>}
                    </div>
                  </div>
                );
              })}
          </div>
        ) : (
          <div style={{ padding: "1.5rem", textAlign: "center", fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
            {polling ? "Polling cycle levels…" : "No data — click Poll Now"}
          </div>
        )}

        <div style={{ padding: "0.5rem 1rem", borderTop: `1px solid ${UI.rule}` }}>
          <span style={{ fontFamily: UI.mono, fontSize: "0.5rem", color: UI.inkLight }}>
            * = cached balance (monitoring canister not a controller of this canister). Green ≥ 2T · Yellow 1–2T · Red &lt; 1T.
          </span>
        </div>
      </div>

      {/* Per-canister table */}
      <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper }}>
        <div style={{ padding: "0.875rem 1.25rem", borderBottom: `1px solid ${UI.rule}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
            Per-Canister Metrics
          </span>
          <button
            onClick={load}
            disabled={loading}
            style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.375rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", color: UI.inkLight }}
          >
            <RefreshCw size={11} />
            Refresh
          </button>
        </div>

        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.75rem", fontFamily: UI.mono }}>
          <thead>
            <tr style={{ borderBottom: `1px solid ${UI.rule}` }}>
              {["Canister", "Balance", "Daily Burn", "Runway", "Memory", "Error Rate"].map((h) => (
                <th key={h} style={{ padding: "0.625rem 1rem", textAlign: "left", fontWeight: 400, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics
              .slice()
              .sort((a, b) => {
                const da = runwayDays(a.cyclesBalance, a.cyclesBurned) ?? Infinity;
                const db = runwayDays(b.cyclesBalance, b.cyclesBurned) ?? Infinity;
                return da - db;   // lowest runway first
              })
              .map((m) => {
                const runway = runwayDays(m.cyclesBalance, m.cyclesBurned);
                const errRate = m.requestCount > 0 ? ((m.errorCount / m.requestCount) * 100).toFixed(1) + "%" : "—";
                const memPct = m.memoryCapacity > 0 ? ((m.memoryBytes / m.memoryCapacity) * 100).toFixed(0) + "%" : "—";
                const rowAlert = runway !== null && runway < RUNWAY_CRIT_DAYS;

                return (
                  <tr
                    key={m.canisterId}
                    style={{ borderBottom: `1px solid ${UI.rule}`, background: rowAlert ? "#fff1f2" : "transparent" }}
                  >
                    <td style={{ padding: "0.625rem 1rem", fontSize: "0.65rem", color: UI.ink }}>
                      <code style={{ fontSize: "0.6rem" }}>{m.canisterId.slice(0, 18)}…</code>
                    </td>
                    <td style={{ padding: "0.625rem 1rem", color: UI.ink }}>
                      {formatCycles(m.cyclesBalance)}
                    </td>
                    <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>
                      {formatCycles(m.cyclesBurned)}/day
                    </td>
                    <td style={{ padding: "0.625rem 1rem", fontWeight: 600, color: runwayColor(runway) }}>
                      {runway !== null ? `${Math.floor(runway)}d` : "—"}
                      {runway !== null && runway < RUNWAY_WARN_DAYS && " ⚠"}
                    </td>
                    <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>{memPct}</td>
                    <td style={{ padding: "0.625rem 1rem", color: m.errorCount > 0 ? UI.rust : UI.inkLight }}>{errRate}</td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>

      <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.06em", color: UI.inkLight }}>
        Daily burn estimated from last snapshot window. Alert threshold: {RUNWAY_WARN_DAYS}-day runway.
        Sorted by lowest runway first.
      </p>
    </div>
  );
}

/** Human label for the method a homeowner submitted with (see submitVerification callers). */
const REPRESENTATIVE_LABELS: Record<string, string> = {
  llc_officer: "LLC officer or member", trustee: "Trustee", poa: "Power of attorney", executor: "Executor or heir",
};
function verificationMethodLabel(method: string): string {
  if (method.startsWith("Representative:")) {
    const rel = method.slice("Representative:".length);
    return `Representative (${REPRESENTATIVE_LABELS[rel] ?? rel})`;
  }
  return ({ UtilityBill: "Utility bill", DeedRecord: "Property deed", TaxRecord: "Tax record" } as Record<string, string>)[method] ?? method;
}

function VerificationCard({
  property,
  onApprove,
  onReject,
}: {
  property: Property;
  onApprove: (id: string, level: "Basic" | "Premium") => Promise<void>;
  onReject: (id: string) => Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const [level, setLevel] = useState<"Basic" | "Premium">("Basic");

  const act = async (fn: () => Promise<void>) => {
    setLoading(true);
    try { await fn(); } finally { setLoading(false); }
  };

  return (
    <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, padding: "1.5rem", display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div>
        <p style={{ fontWeight: 700, fontSize: "0.95rem", color: UI.ink, marginBottom: "0.25rem" }}>
          {property.address}, {property.city}, {property.state} {property.zipCode}
        </p>
        <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight }}>
          ID: {String(property.id)} · Owner: <code style={{ fontSize: "0.7rem", background: UI.paper, padding: "0.1rem 0.3rem" }}>{property.owner}</code>
        </p>
        <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginTop: "0.25rem" }}>
          Built: {String(property.yearBuilt)} · {String(property.squareFeet)} sq ft · {property.propertyType}
        </p>
        {(property.verificationMethod || property.nameOnDocument) && (
          <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginTop: "0.25rem" }}>
            {property.verificationMethod && <>Submitted: {verificationMethodLabel(property.verificationMethod)}</>}
            {property.verificationMethod && property.nameOnDocument && " · "}
            {property.nameOnDocument && <>Name on document: {property.nameOnDocument}</>}
            {property.nameOnId && <> · Name on ID: {property.nameOnId}</>}
          </p>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight }}>Approve as:</span>
          <select
            value={level}
            onChange={(e) => setLevel(e.target.value as "Basic" | "Premium")}
            disabled={loading}
            style={{ padding: "0.375rem 0.625rem", border: `1px solid ${UI.rule}`, fontSize: "0.8rem", background: V2_COLORS.paper, cursor: "pointer" }}
          >
            <option value="Basic">Basic (Utility Bill)</option>
            <option value="Premium">Premium (Deed / Tax Record)</option>
          </select>
        </div>
        <button
          onClick={() => act(() => onApprove(property.id, level))}
          disabled={loading}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", border: `1px solid ${UI.sage}`, background: V2_COLORS.paper, color: UI.sage, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.6 : 1 }}
        >
          <CheckCircle size={12} /> Approve
        </button>
        <button
          onClick={() => act(() => onReject(property.id))}
          disabled={loading}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", border: `1px solid ${UI.rust}`, background: V2_COLORS.paper, color: UI.rust, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.6 : 1 }}
        >
          <XCircle size={12} /> Reject
        </button>
      </div>
    </div>
  );
}

function TierManager() {
  const [principal, setPrincipal] = useState("");
  const [tier, setTier] = useState<SubscriptionTier>("Pro");
  const [loading, setLoading] = useState(false);

  const handleSet = async () => {
    if (!principal.trim()) { toast.error("Enter a principal"); return; }
    setLoading(true);
    try {
      await paymentService.grantSubscription(principal.trim(), tier);
      toast.success(`Set ${principal.trim().slice(0, 12)}… to ${tier}`);
      setPrincipal("");
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to set tier"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, padding: "1.5rem" }}>
      <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "1.25rem" }}>
        Set Subscription Tier
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: "1rem", maxWidth: "32rem" }}>
        <div>
          <label className="form-label">User Principal</label>
          <input
            value={principal}
            onChange={(e) => setPrincipal(e.target.value)}
            placeholder="abc12-xyz34-..."
            className="form-input"
            style={{ fontFamily: UI.mono }}
          />
        </div>

        <div>
          <label className="form-label" style={{ display: "block", marginBottom: "0.5rem" }}>Tier</label>
          <div style={{ display: "flex", gap: "1rem" }}>
            {TIERS.map((t) => (
              <button
                key={t}
                onClick={() => setTier(t)}
                style={{
                  flex: 1, padding: "0.5rem 0.75rem",
                  fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase",
                  cursor: "pointer",
                  border: `1px solid ${UI.rule}`,
                  background: tier === t ? UI.ink : V2_COLORS.paper,
                  color: tier === t ? V2_COLORS.paper : UI.inkLight,
                }}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <button
          onClick={handleSet}
          disabled={loading || !principal.trim()}
          style={{ padding: "0.625rem 1.5rem", border: `1px solid ${UI.ink}`, background: UI.ink, color: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: loading || !principal.trim() ? "not-allowed" : "pointer", opacity: loading || !principal.trim() ? 0.6 : 1, alignSelf: "flex-start" }}
        >
          {loading ? "Saving…" : "Set Tier"}
        </button>
      </div>

      <div style={{ marginTop: "1.5rem", border: `1px solid ${UI.rule}`, padding: "1rem" }}>
        <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.5rem" }}>Tier limits</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "1rem" }}>
          {[
            { tier: "Free",          props: "1 property",      quotes: "3 open requests" },
            { tier: "Pro",           props: "20 properties",   quotes: "Unlimited" },
            { tier: "ContractorPro", props: "Unlimited",       quotes: "Unlimited" },
          ].map((r) => (
            <div key={r.tier} style={{ background: V2_COLORS.paper, padding: "0.625rem 0.875rem", border: `1px solid ${UI.rule}` }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.ink, fontWeight: 700 }}>{r.tier}</p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>{r.props} · {r.quotes}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const REFERRAL_STATUS_LABEL: Record<ReferralFeeStatus, string> = {
  Pending: "Awaiting verification", Due: "Charging", Paid: "Paid", PaymentFailed: "Card declined", Waived: "Waived",
};
const REFERRAL_REASON_LABEL: Record<string, string> = {
  verified_job: "Job verified", accepted_60_days: "60 days after acceptance", off_app_job: "Verified job without an accepted bid",
};

function ReferralPipeline() {
  const [fees, setFees]       = useState<ReferralFee[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [waiving, setWaiving] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      setFees(await feeService.getAllReferralFees());
    } catch {
      toast.error("Failed to load referral fees");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const waive = async (f: ReferralFee) => {
    const note = window.prompt(`Why waive ${f.id} ($${(f.feeCents / 100).toFixed(2)})? The contractor sees this note.`);
    if (!note?.trim()) return;
    setWaiving(f.id);
    try {
      const updated = await feeService.waiveReferralFee(f.id, note.trim().slice(0, 300));
      setFees((prev) => prev?.map((x) => (x.id === updated.id ? updated : x)) ?? null);
      toast.success(`${f.id} waived`);
    } catch (e: any) {
      toast.error(errorMessage(e, "Couldn't waive the fee"));
    } finally {
      setWaiving(null);
    }
  };

  const sum = (st: ReferralFeeStatus[]) => {
    const xs = fees?.filter((f) => st.includes(f.status)) ?? [];
    return { cents: xs.reduce((a, f) => a + f.feeCents, 0), count: xs.length };
  };
  const pending   = sum(["Pending"]);
  const owed      = sum(["Due", "PaymentFailed"]);
  const collected = sum(["Paid"]);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1.25rem", flexWrap: "wrap", gap: "0.75rem" }}>
        <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.65rem", letterSpacing: "0.06em", color: V2_COLORS.muted }}>
          Contractor Free referral fees: {referralService.REFERRAL_FEE_RATE * 100}% of each accepted bid, ${referralService.REFERRAL_FEE_FLOOR_CENTS / 100} minimum. Charged to the contractor's saved card when the job is verified, or 60 days after acceptance. Waive any fee that isn't paid.
        </p>
        <button
          onClick={load}
          disabled={loading}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.375rem 0.875rem", border: `1px solid ${V2_COLORS.border}`, background: V2_COLORS.paper, fontFamily: V2_FONTS.body, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", color: V2_COLORS.muted }}
        >
          <RefreshCw size={11} data-motion="essential" style={{ animation: loading ? "spin 1s linear infinite" : "none" }} />
          Refresh
        </button>
      </div>

      {/* Summary cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "1rem", marginBottom: "1.5rem" }}>
        {[
          { label: "Pending fees",   value: formatCentsExact(pending.cents),   note: `${pending.count} awaiting verification` },
          { label: "Owed now",       value: formatCentsExact(owed.cents),      note: `${owed.count} charging or declined` },
          { label: "Collected fees", value: formatCentsExact(collected.cents), note: `${collected.count} paid` },
        ].map((card) => (
          <div key={card.label} style={{ background: V2_COLORS.paper, border: `1px solid ${V2_COLORS.border}`, padding: "1rem 1.25rem" }}>
            <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.55rem", letterSpacing: "0.12em", textTransform: "uppercase", color: V2_COLORS.muted, marginBottom: "0.375rem" }}>{card.label}</p>
            <p style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "1.5rem", lineHeight: 1, color: V2_COLORS.ink, marginBottom: "0.25rem" }}>{card.value}</p>
            <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.6rem", color: V2_COLORS.muted }}>{card.note}</p>
          </div>
        ))}
      </div>

      {loading ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}>
          <div className="spinner-lg" />
        </div>
      ) : fees === null || fees.length === 0 ? (
        <div style={{ border: `1px dashed ${V2_COLORS.border}`, padding: "3rem", textAlign: "center" }}>
          <DollarSign size={32} color={V2_COLORS.border} style={{ margin: "0 auto 0.75rem" }} />
          <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.65rem", letterSpacing: "0.06em", color: V2_COLORS.muted }}>
            No referral fees yet. A fee opens when a homeowner accepts a bid from a contractor without ContractorPro.
          </p>
        </div>
      ) : (
        <div style={{ border: `1px solid ${V2_COLORS.border}`, borderRadius: 0, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ background: V2_COLORS.lblue }}>
                {["Fee", "Contractor", "Service", "Bid", "Status", "Why", "Fee amount", ""].map((h) => (
                  <th key={h} style={{ textAlign: "left", padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: V2_COLORS.muted, borderBottom: `1px solid ${V2_COLORS.border}` }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {fees.map((f, i) => (
                <tr key={f.id} style={{ borderBottom: i < fees.length - 1 ? `1px solid ${V2_COLORS.border}` : "none", background: i % 2 === 0 ? V2_COLORS.paper : V2_COLORS.lblue }}>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.65rem", color: V2_COLORS.ink, fontWeight: 600 }}>{f.id}<div style={{ fontWeight: 400, color: V2_COLORS.muted }}>{f.quoteId}{f.jobId ? ` · ${f.jobId}` : ""}</div></td>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.mono, fontSize: "0.6rem", color: V2_COLORS.muted, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={f.contractor}>{f.contractor}</td>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.65rem", color: V2_COLORS.muted }}>{f.serviceType}</td>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.65rem", color: V2_COLORS.muted }}>{formatCentsExact(f.bidCents)}</td>
                  <td style={{ padding: "0.625rem 1rem" }}>
                    <span style={{ fontFamily: V2_FONTS.body, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", padding: "2px 8px", background: f.status === "Paid" ? "#dcfce7" : V2_COLORS.attentionBg, color: f.status === "Paid" ? "#16a34a" : V2_COLORS.ink }}>
                      {REFERRAL_STATUS_LABEL[f.status]}
                    </span>
                    {f.payUrl && f.status === "PaymentFailed" && <a href={f.payUrl} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 6, fontSize: "0.6rem", color: V2_COLORS.blue }}>Invoice</a>}
                  </td>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.6rem", color: V2_COLORS.muted }}>{f.status === "Waived" ? f.reason : (REFERRAL_REASON_LABEL[f.reason] ?? f.reason)}</td>
                  <td style={{ padding: "0.625rem 1rem", fontFamily: V2_FONTS.body, fontSize: "0.65rem", color: V2_COLORS.ink, fontWeight: 700 }}>
                    {formatCentsExact(f.feeCents)}
                    {referralService.isFloored(f.bidCents) && (
                      <span style={{ marginLeft: "0.375rem", fontFamily: V2_FONTS.body, fontSize: "0.5rem", letterSpacing: "0.06em", color: V2_COLORS.amberText, background: V2_COLORS.amberBg, border: `1px solid ${V2_COLORS.amberBorder}`, borderRadius: 3, padding: "1px 4px" }}>
                        MIN
                      </span>
                    )}
                  </td>
                  <td style={{ padding: "0.625rem 1rem" }}>
                    {f.status !== "Paid" && f.status !== "Waived" && (
                      <button
                        onClick={() => waive(f)}
                        disabled={waiving === f.id}
                        style={{ padding: "0.25rem 0.625rem", border: `1px solid ${V2_COLORS.border}`, background: V2_COLORS.paper, fontFamily: V2_FONTS.body, fontSize: "0.6rem", cursor: "pointer", color: V2_COLORS.ink }}
                      >
                        Waive
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ContractorVerificationTab() {
  const [contractors, setContractors] = useState<ContractorProfile[]>([]);
  const [loading, setLoading]         = useState(false);
  const [verifying, setVerifying]     = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const all = await contractorService.search();
      setContractors(all);
    } catch {
      toast.error("Failed to load contractors");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleVerify = async (principalText: string) => {
    setVerifying(principalText);
    try {
      await contractorService.verifyContractor(principalText);
      toast.success("Contractor verified");
      setContractors((prev) =>
        prev.map((c) => c.id === principalText ? { ...c, isVerified: true } : c)
      );
    } catch (err: any) {
      toast.error(errorMessage(err, "Verification failed"));
    } finally {
      setVerifying(null);
    }
  };

  const unverified = contractors.filter((c) => !c.isVerified);
  const verified   = contractors.filter((c) =>  c.isVerified);

  if (loading) {
    return (
      <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}>
        <div className="spinner-lg" />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight }}>
          {unverified.length} unverified · {verified.length} verified
        </p>
        <button
          onClick={load}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.375rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", color: UI.inkLight }}
        >
          <RefreshCw size={11} /> Refresh
        </button>
      </div>

      {unverified.length === 0 ? (
        <div style={{ border: `1px dashed ${UI.rule}`, padding: "3rem", textAlign: "center" }}>
          <CheckCircle size={32} color={UI.rule} style={{ margin: "0 auto 0.75rem" }} />
          <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight }}>All contractors are verified.</p>
        </div>
      ) : (
        <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: UI.mono, fontSize: "0.7rem" }}>
            <thead>
              <tr style={{ borderBottom: `1px solid ${UI.rule}` }}>
                {["Name", "Contact", "Specialties", "License", "Trust Score", "Source", "Action"].map((h) => (
                  <th key={h} style={{ padding: "0.625rem 1rem", textAlign: "left", fontWeight: 400, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {unverified.map((c) => (
                <tr key={c.id} style={{ borderBottom: `1px solid ${UI.rule}` }}>
                  <td style={{ padding: "0.625rem 1rem", color: UI.ink, fontWeight: 600 }}>{c.name}</td>
                  <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>{c.email} · {c.phone}</td>
                  <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>{c.specialties.join(", ")}</td>
                  <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>{c.licenseNumber ?? "—"}</td>
                  <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>{c.trustScore}</td>
                  <td style={{ padding: "0.625rem 1rem", color: UI.inkLight }}>
                    {c.origin.type === "GuestSigned" ? `Guest-signed (Job #${c.origin.jobId})` : "Self-registered"}
                  </td>
                  <td style={{ padding: "0.625rem 1rem" }}>
                    <button
                      onClick={() => handleVerify(c.id)}
                      disabled={verifying === c.id}
                      style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem", padding: "0.375rem 0.875rem", border: `1px solid ${UI.sage}`, background: V2_COLORS.paper, color: UI.sage, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", cursor: verifying === c.id ? "not-allowed" : "pointer", opacity: verifying === c.id ? 0.6 : 1 }}
                    >
                      <Shield size={11} /> {verifying === c.id ? "Verifying…" : "Verify"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function AdminDashboardPage() {
  const { isAuthenticated, principal } = useAuthStore();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [tab, setTab] = useState<Tab>("verifications");
  const [pending, setPending] = useState<Property[]>([]);
  const [loadingPending, setLoadingPending] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  useEffect(() => {
    if (!principal) return;
    propertyService.isAdmin(principal).then(setIsAdmin).catch(() => setIsAdmin(false));
  }, [principal]);

  const loadPending = async () => {
    setLoadingPending(true);
    try {
      const props = await propertyService.getPendingVerifications();
      setPending(props);
    } catch {
      toast.error("Failed to load pending verifications");
    } finally {
      setLoadingPending(false);
      setLastRefreshed(new Date());
    }
  };

  useEffect(() => {
    if (isAdmin && tab === "verifications") loadPending();
  }, [isAdmin, tab]);

  if (!isAuthenticated || isAdmin === null) {
    return (
      <Layout>
        <div style={{ display: "flex", justifyContent: "center", padding: "4rem" }}>
          <div className="spinner-lg" />
        </div>
      </Layout>
    );
  }

  if (isAdmin === false) return <Navigate to="/dashboard" replace />;

  const handleApprove = async (id: string, level: "Basic" | "Premium") => {
    await propertyService.verifyProperty(id, level as VerificationLevel);
    toast.success(`Property approved as ${level}`);
    setPending((prev) => prev.filter((p) => p.id !== id));
  };

  const handleReject = async (id: string) => {
    await propertyService.verifyProperty(id, "Unverified");
    toast.success("Property rejected — returned to Unverified");
    setPending((prev) => prev.filter((p) => p.id !== id));
  };

  return (
    <Layout>
      <div style={{ maxWidth: "60rem", margin: "0 auto", padding: "2rem 1.5rem" }}>

        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "2rem", flexWrap: "wrap", gap: "1rem" }}>
          <div>
            <div style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.5rem" }}>
              Admin
            </div>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "2rem", lineHeight: 1, marginBottom: "0.375rem" }}>
              Admin Dashboard
            </h1>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight }}>
              Principal: <code style={{ background: UI.paper, padding: "0.1rem 0.4rem" }}>{principal}</code>
            </p>
          </div>
        </div>

        {/* Metrics bar */}
        <div style={{ display: "flex", gap: "1rem", marginBottom: "1.5rem" }}>
          <div style={{ flex: 1, background: V2_COLORS.paper, padding: "0.875rem 1.25rem", display: "flex", alignItems: "center", gap: "0.75rem", border: `1px solid ${UI.rule}` }}>
            <div style={{ flex: 1 }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>Pending Verifications</p>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                <span style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "1.5rem", lineHeight: 1, color: pending.length > 0 ? UI.rust : UI.ink }}>{pending.length}</span>
                {pending.length > 0 && (
                  <span style={{ display: "inline-flex", alignItems: "center", padding: "0.15rem 0.5rem", background: UI.rust, color: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase" }}>
                    Action needed
                  </span>
                )}
              </div>
            </div>
          </div>
          <div style={{ flex: 1, background: V2_COLORS.paper, padding: "0.875rem 1.25rem", border: `1px solid ${UI.rule}` }}>
            <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>Last Refreshed</p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.7rem", color: UI.ink }}>
              {lastRefreshed ? lastRefreshed.toLocaleTimeString() : "—"}
            </p>
          </div>
          <div style={{ background: V2_COLORS.paper, padding: "0.875rem 1.25rem", display: "flex", alignItems: "center", border: `1px solid ${UI.rule}` }}>
            <button
              onClick={loadPending}
              disabled={loadingPending}
              style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", border: `1px solid ${UI.rule}`, background: loadingPending ? UI.paper : V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: loadingPending ? "not-allowed" : "pointer", color: UI.inkLight, opacity: loadingPending ? 0.7 : 1 }}
            >
              <RefreshCw size={11} data-motion="essential" style={{ animation: loadingPending ? "spin 1s linear infinite" : "none" }} />
              {loadingPending ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div style={{ display: "flex", borderBottom: `1px solid ${UI.rule}`, marginBottom: "1.5rem" }}>
          {([
            { id: "verifications", label: `Verifications${pending.length > 0 ? ` (${pending.length})` : ""}` },
            { id: "successors",    label: "Successor Claims" },
            { id: "contractors",   label: "Contractors" },
            { id: "tiers",         label: "Subscription Tiers" },
            { id: "cycles",        label: "Cycles & Health" },
            { id: "referrals",     label: "Referral Fees" },
          ] as { id: Tab; label: string }[]).map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                padding: "0.625rem 1.25rem",
                fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase",
                color: tab === t.id ? UI.rust : UI.inkLight,
                border: "none", borderBottom: tab === t.id ? `2px solid ${UI.rust}` : "2px solid transparent",
                background: "transparent", cursor: "pointer", marginBottom: "-1px",
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Verifications tab */}
        {tab === "verifications" && (
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1rem" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight }}>
                Properties awaiting ownership verification review.
              </p>
              <button
                onClick={loadPending}
                disabled={loadingPending}
                style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.375rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", color: UI.inkLight }}
              >
                <RefreshCw size={11} data-motion="essential" style={{ animation: loadingPending ? "spin 1s linear infinite" : "none" }} />
                Refresh
              </button>
            </div>

            {loadingPending ? (
              <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}>
                <div className="spinner-lg" />
              </div>
            ) : pending.length === 0 ? (
              <div style={{ border: `1px dashed ${UI.rule}`, padding: "3rem", textAlign: "center" }}>
                <CheckCircle size={32} color={UI.rule} style={{ margin: "0 auto 0.75rem" }} />
                <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight }}>No pending verifications. All caught up!</p>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                {pending.map((p) => (
                  <VerificationCard key={String(p.id)} property={p} onApprove={handleApprove} onReject={handleReject} />
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "successors" && <SuccessionReviewTab />}

        {tab === "contractors" && <ContractorVerificationTab />}

        {tab === "tiers" && <TierManager />}

        {tab === "cycles" && <CyclesDashboard />}

        {tab === "referrals" && <ReferralPipeline />}
      </div>
    </Layout>
  );
}
