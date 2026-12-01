/**
 * Resale-Ready Milestone Screen (8.5.2)
 *
 * Full-page milestone view shown at the 12-month mark (and accessible anytime).
 * Shows record depth, HomeGentic score, and what a buyer would see.
 */

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Share2, ExternalLink, Trophy, TrendingUp, Shield } from "lucide-react";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/Button";
import { propertyService, Property } from "@/services/property";
import { jobService, Job, type JobCloseout } from "@/services/job";
import { closeoutReview } from "@/services/jobCloseout";
import { reportService, propertyToInput, jobToInput } from "@/services/report";
import { computeScore, computeBreakdown, getScoreGrade, premiumEstimate, isCertified, loadHistory } from "@/services/scoreService";
import { certService } from "@/services/cert";
import toast from "react-hot-toast";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { formatCents } from "@/utils/format";

const UI = {
  ink:      V2_COLORS.ink,
  paper:    V2_COLORS.paper,
  rule:     V2_COLORS.border,
  rust:     V2_COLORS.blue,
  inkLight: V2_COLORS.muted,
  sage:     V2_COLORS.blue,
  gold:     V2_COLORS.muted,
  serif:    V2_FONTS.display,
  mono:     V2_FONTS.body,
  sans:     V2_FONTS.body,
};

function ScoreArc({ score }: { score: number }) {
  const cx = 70, cy = 75, r = 54;
  const C  = 2 * Math.PI * r;
  const arc    = C * 0.75;
  const filled = arc * (score / 100);
  const color  = score >= 88 ? UI.gold : score >= 75 ? UI.sage : score >= 50 ? V2_COLORS.muted : UI.rust;
  const grade  = score >= 88 ? "CERTIFIED" : score >= 75 ? "GREAT" : score >= 50 ? "GOOD" : "FAIR";
  return (
    <svg viewBox="0 0 140 130" style={{ width: "9rem", height: "auto" }}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={`${UI.rule}88`} strokeWidth={9}
        strokeDasharray={`${arc} ${C}`} strokeLinecap="butt" transform={`rotate(-225, ${cx}, ${cy})`} />
      <circle cx={cx} cy={cy} r={r} fill="none" stroke={color} strokeWidth={9}
        strokeDasharray={`${filled.toFixed(2)} ${C}`} strokeLinecap="butt" transform={`rotate(-225, ${cx}, ${cy})`} />
      <text x={cx} y={cy - 4} textAnchor="middle" fontFamily={V2_FONTS.display}
        fontWeight="900" fontSize="30" fill={UI.ink}>{score}</text>
      <text x={cx} y={cy + 14} textAnchor="middle" fontFamily={V2_FONTS.body}
        fontSize="8" fill={UI.inkLight} letterSpacing="1">/100</text>
      <text x={cx} y={cy + 28} textAnchor="middle" fontFamily={V2_FONTS.body}
        fontSize="8" fill={color} letterSpacing="2">{grade}</text>
    </svg>
  );
}

export default function ResaleReadyPage() {
  const navigate = useNavigate();
  const [properties, setProperties] = useState<Property[]>([]);
  const [jobs,       setJobs]       = useState<Job[]>([]);
  const [loading,    setLoading]    = useState(true);
  const [shareLink,  setShareLink]  = useState<string | null>(null);
  const [closeouts,  setCloseouts]  = useState<JobCloseout[]>([]);

  useEffect(() => {
    Promise.all([
      propertyService.getMyProperties(),
      jobService.getAll(),
    ]).then(([props, js]) => {
      setProperties(props);
      setJobs(js);
      // #716: permit statuses and lien waivers on file.
      if (props.length > 0) {
        jobService.getCloseouts(props.map((p) => String(p.id))).then(setCloseouts).catch(() => setCloseouts([]));
      }
    }).finally(() => setLoading(false));
  }, []);

  const score       = computeScore(jobs, properties);
  const grade       = getScoreGrade(score);
  const certified   = isCertified(score, jobs);
  const verifiedJobs = jobs.filter((j) => j.status === "verified");
  const totalValue  = jobs.reduce((s, j) => s + j.amount, 0);
  const uniqueTypes = new Set(verifiedJobs.map((j) => j.serviceType)).size;
  const premium     = premiumEstimate(score);
  const history     = loadHistory();
  const scoreGain   = history.length >= 2
    ? score - history[0].score
    : 0;

  const property    = properties[0] ?? null;

  async function handleGenerateShareLink() {
    if (!property) return;
    try {
      const link = await reportService.generateReport(
        String(property.id),
        propertyToInput(property),
        jobs.map(jobToInput),
        [],
        [],
        null,
        "Public"
      );
      const url = `${window.location.origin}/report/${link.token}`;
      setShareLink(url);
      await navigator.clipboard.writeText(url);
      toast.success("Buyer report link copied to clipboard!");
    } catch {
      toast.error("Could not generate share link");
    }
  }

  async function handleCopyCert() {
    const payload = { address: property?.address ?? "", score, grade, certified, generatedAt: Date.now(), breakdown: computeBreakdown(jobs, properties) };
    const { token } = await certService.issueCert(String(properties[0]?.id ?? ""), payload);
    const url = `${window.location.origin}/cert/${token}`;
    navigator.clipboard.writeText(url);
    toast.success("Lender certificate link copied!");
  }

  if (loading) {
    return (
      <Layout>
        <div style={{ minHeight: "60vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div className="spinner-lg" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div style={{ maxWidth: "52rem", margin: "0 auto", padding: "2rem 1.5rem 5rem" }}>

        {/* Back */}
        <button
          onClick={() => navigate("/dashboard")}
          style={{ display: "flex", alignItems: "center", gap: "0.375rem", background: "none", border: "none", cursor: "pointer", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", color: UI.inkLight, marginBottom: "2rem" }}
        >
          <ArrowLeft size={13} /> Dashboard
        </button>

        {/* Hero */}
        <div style={{ background: UI.ink, padding: "2.5rem", marginBottom: "2rem", display: "flex", alignItems: "center", gap: "2rem", flexWrap: "wrap" }}>
          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.5rem" }}>
              <Trophy size={14} color={V2_COLORS.mutedOnDark} />
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.18em", textTransform: "uppercase", color: V2_COLORS.mutedOnDark }}>
                Resale-Ready
              </p>
            </div>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "2rem", lineHeight: 1.1, color: UI.paper, marginBottom: "0.75rem" }}>
              Your Home History<br />Is Working For You
            </h1>
            <p style={{ fontFamily: UI.sans, fontSize: "0.9rem", color: "rgba(244,241,235,0.7)", fontWeight: 300, maxWidth: "28rem" }}>
              {verifiedJobs.length} verified records. ${(totalValue / 100).toLocaleString()} documented.
              {scoreGain > 0 && ` Score up +${scoreGain} pts since you joined.`}
            </p>
          </div>
          <ScoreArc score={score} />
        </div>

        {/* Stats grid */}
        <div className="rsp-grid-4" style={{ border: `1px solid ${UI.rule}`, marginBottom: "2rem" }}>
          {[
            { label: "HomeGentic Score",     value: String(score),                          sub: grade },
            { label: "Verified Records",  value: String(verifiedJobs.length),            sub: "signed off" },
            { label: "Value Documented",  value: formatCents(totalValue), sub: "across all jobs" },
            { label: "Systems Covered",   value: String(uniqueTypes),                    sub: "service categories" },
          ].map((stat, i, arr) => (
            <div key={stat.label} style={{
              padding: "1.25rem", textAlign: "center", background: V2_COLORS.paper,
              borderRight: i < arr.length - 1 ? `1px solid ${UI.rule}` : "none",
            }}>
              <p style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.625rem", lineHeight: 1 }}>{stat.value}</p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", color: UI.sage, marginTop: "0.125rem" }}>{stat.sub}</p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginTop: "0.25rem" }}>{stat.label}</p>
            </div>
          ))}
        </div>

        {/* Bid to List: start a listing */}
        <div style={{ border: `1px solid ${UI.rule}`, background: "#F0F7FF", padding: "1.25rem 1.5rem", marginBottom: "2rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>
              Ready to Sell?
            </p>
            <p style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1rem", marginBottom: "0.25rem" }}>
              Let local agents compete for your listing with Bid to List
            </p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
              Verified agents send sealed proposals with their commission and marketing plan. You compare them and pick one.
            </p>
          </div>
          <Link
            to="/sell"
            style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", padding: "0.5rem 1.25rem", background: "#1B3266", color: "#fff", textDecoration: "none", flexShrink: 0 }}
          >
            Start Bid to List →
          </Link>
        </div>

        {/* Buyer premium estimate */}
        {premium && (
          <div style={{ border: `1px solid ${UI.rule}`, padding: "1.5rem", marginBottom: "2rem", background: V2_COLORS.paper, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>
                Estimated Buyer Premium
              </p>
              <p style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "2rem", lineHeight: 1, color: UI.sage }}>
                ${premium.low.toLocaleString()} – ${premium.high.toLocaleString()}
              </p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.375rem" }}>
                Based on HomeGentic Score {score} ({grade}). Verified records typically add 1–10% in US markets.
              </p>
            </div>
            <TrendingUp size={36} color={`${UI.sage}88`} />
          </div>
        )}

        {/* HomeGentic Certified badge */}
        {certified && (
          <div style={{ border: `2px solid ${UI.gold}`, padding: "1.25rem 1.5rem", marginBottom: "2rem", background: V2_COLORS.attentionBg, display: "flex", alignItems: "center", gap: "1rem" }}>
            <Shield size={28} color={UI.gold} />
            <div>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.gold, marginBottom: "0.125rem" }}>
                HomeGentic Certified™
              </p>
              <p style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1rem" }}>
                Score ≥ 88 — qualifies for pre-inspection waiver consideration
              </p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.2rem" }}>
                Ask your real estate agent about listing with HomeGentic Certified status.
              </p>
            </div>
          </div>
        )}

        {/* Share actions */}
        <div style={{ border: `1px solid ${UI.rule}`, marginBottom: "2rem" }}>
          <div style={{ padding: "1rem 1.25rem", borderBottom: `1px solid ${UI.rule}`, background: UI.paper }}>
            <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
              Share Your Record
            </p>
          </div>
          <div style={{ padding: "1.25rem", display: "flex", flexDirection: "column", gap: "0.875rem" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
              <div>
                <p style={{ fontSize: "0.875rem", fontWeight: 500, marginBottom: "0.2rem" }}>Buyer Report Link</p>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
                  Share your full maintenance history with a prospective buyer or agent
                </p>
                {shareLink && (
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.sage, marginTop: "0.25rem", wordBreak: "break-all" }}>
                    {shareLink}
                  </p>
                )}
              </div>
              <Button
                variant="outline"
                icon={<Share2 size={13} />}
                onClick={handleGenerateShareLink}
                disabled={!property}
              >
                {shareLink ? "Copy Again" : "Generate & Copy Link"}
              </Button>
            </div>

            <div style={{ borderTop: `1px solid ${UI.rule}`, paddingTop: "0.875rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
              <div>
                <p style={{ fontSize: "0.875rem", fontWeight: 500, marginBottom: "0.2rem" }}>Lender Certificate</p>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
                  Score-only link for mortgage lenders — no personal data exposed
                </p>
              </div>
              <Button variant="outline" icon={<ExternalLink size={13} />} onClick={handleCopyCert} disabled={!property}>
                Copy Certificate Link
              </Button>
            </div>

            {/* 8.5.4 — Milestone share card text */}
            {property && (
              <div style={{ borderTop: `1px solid ${UI.rule}`, paddingTop: "0.875rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
                <div>
                  <p style={{ fontSize: "0.875rem", fontWeight: 500, marginBottom: "0.2rem" }}>Share Your Milestone</p>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
                    Copy a shareable text snippet for social media or neighborhood groups
                  </p>
                </div>
                <button
                  onClick={() => {
                    const verifiedCount = jobs.filter((j) => j.verified || j.status === "verified").length;
                    const grade = getScoreGrade(score);
                    const text = `My home at ${property.address} has a HomeGentic Score of ${score} (${grade}) — ${verifiedCount} verified maintenance records on the blockchain. Ready to sell with full documented history. #HomeGentic #HomeMaintenance`;
                    navigator.clipboard.writeText(text);
                    toast.success("Share text copied!");
                  }}
                  style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0.375rem 0.875rem", border: `1px solid ${UI.rule}`, color: UI.inkLight, background: "none", cursor: "pointer", flexShrink: 0 }}
                >
                  Copy Share Text
                </button>
              </div>
            )}

            <div style={{ borderTop: `1px solid ${UI.rule}`, paddingTop: "0.875rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
              <div>
                <p style={{ fontSize: "0.875rem", fontWeight: 500, marginBottom: "0.2rem" }}>Insurance Defense Report</p>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
                  Print-ready PDF for insurer submission (Roofing, HVAC, Electrical, Plumbing)
                </p>
              </div>
              <Button variant="outline" onClick={() => navigate("/insurance-defense")}>
                View Insurance Report →
              </Button>
            </div>
          </div>
        </div>

        {/* #716 — permits and lien waivers on record for the first home */}
        {property && (
          <CloseoutSummary
            propertyId={String(property.id)}
            jobs={jobs.filter((j) => j.propertyId === String(property.id))}
            closeouts={closeouts}
          />
        )}

        {/* What a buyer sees preview */}
        {property && (
          <div style={{ border: `1px solid ${UI.rule}` }}>
            <div style={{ padding: "1rem 1.25rem", borderBottom: `1px solid ${UI.rule}`, background: UI.paper, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
                What a Buyer Sees
              </p>
              {shareLink && (
                <a
                  href={shareLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.rust, textDecoration: "none", display: "flex", alignItems: "center", gap: "0.25rem" }}
                >
                  Open report <ExternalLink size={11} />
                </a>
              )}
            </div>
            <div style={{ padding: "1.25rem", background: V2_COLORS.paper }}>
              <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
                <div>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.2rem" }}>Property</p>
                  <p style={{ fontSize: "0.875rem", fontWeight: 500 }}>{property.address}</p>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>{property.city}, {property.state}</p>
                </div>
                <div>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.2rem" }}>Verification</p>
                  <p style={{ fontSize: "0.875rem", fontWeight: 500, color: property.verificationLevel === "Premium" ? UI.sage : property.verificationLevel === "Basic" ? V2_COLORS.ink : UI.inkLight }}>
                    {property.verificationLevel}
                  </p>
                </div>
                <div>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.2rem" }}>Year Built</p>
                  <p style={{ fontSize: "0.875rem", fontWeight: 500 }}>{String(property.yearBuilt)}</p>
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                {Array.from(new Set(verifiedJobs.map((j) => j.serviceType))).slice(0, 8).map((type) => (
                  <span key={type} style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.06em", padding: "0.25rem 0.6rem", border: `1px solid ${UI.sage}`, color: UI.sage }}>
                    ✓ {type}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 8.5.5 — Advocate / referral prompt */}
        <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, padding: "1.25rem 1.5rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.375rem" }}>
              Know a homeowner who should have this?
            </p>
            <p style={{ fontSize: "0.875rem", color: UI.ink, fontWeight: 300, lineHeight: 1.5 }}>
              Every homeowner deserves verified records before they sell. Share HomeGentic with a neighbor, friend, or family member.
            </p>
          </div>
          <button
            onClick={() => {
              navigator.clipboard.writeText(window.location.origin);
              toast.success("HomeGentic link copied — share it with a friend!");
            }}
            style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", padding: "0.5rem 1.25rem", border: `1px solid ${UI.rust}`, color: UI.rust, background: "none", cursor: "pointer", flexShrink: 0 }}
          >
            Copy Referral Link
          </button>
        </div>

      </div>
    </Layout>
  );
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * #716: open or expired permits and larger contractor jobs with no final lien
 * waiver on file, from the household's own record. Never says the home is
 * lien-free: a title search is what shows recorded liens.
 */
function CloseoutSummary({ propertyId, jobs, closeouts }: { propertyId: string; jobs: Job[]; closeouts: JobCloseout[] }) {
  const r = closeoutReview(jobs, closeouts);
  const lines: { text: string; names: Job[] }[] = [
    { text: `${plural(r.openPermits.length, "open permit", "open permits")}`, names: r.openPermits },
    { text: `${plural(r.expiredPermits.length, "expired permit", "expired permits")}`, names: r.expiredPermits },
    { text: `${plural(r.unrecordedPermits.length, "permit with no status recorded", "permits with no status recorded")}`, names: r.unrecordedPermits },
    {
      text: `${plural(r.missingWaiver.length, "contractor job", "contractor jobs")} over $2,500 with no final lien waiver on file`,
      names: r.missingWaiver,
    },
  ].filter((l) => l.names.length > 0);
  return (
    <section style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, padding: "1.25rem 1.5rem" }}>
      <h2 style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, margin: "0 0 0.75rem", fontWeight: 500 }}>
        Permits and lien waivers
      </h2>
      {lines.length === 0 ? (
        <p style={{ fontSize: "0.875rem", color: UI.ink, margin: "0 0 0.5rem", lineHeight: 1.5 }}>
          No open or expired permits recorded, and every contractor job over $2,500 has a final lien waiver on file.
        </p>
      ) : (
        <ul style={{ margin: "0 0 0.5rem", paddingLeft: "1.1rem", fontSize: "0.875rem", color: UI.ink, lineHeight: 1.6 }}>
          {lines.map((l) => (
            <li key={l.text}>
              {l.text}
              <span style={{ color: UI.inkLight }}>
                {": "}
                {l.names.slice(0, 5).map((j) => j.description || j.serviceType).join(", ")}
                {l.names.length > 5 ? ", …" : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p style={{ fontSize: "0.75rem", color: UI.inkLight, margin: "0 0 0.75rem", lineHeight: 1.5 }}>
        From what you&apos;ve recorded on your jobs. A buyer&apos;s title search is what shows whether a lien was recorded,
        and your permit office can confirm a permit&apos;s status.
      </p>
      <Link to={`/properties/${propertyId}/closeout`} style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.rust, textDecoration: "none" }}>
        Review permits and lien waivers →
      </Link>
    </section>
  );
}
