import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { TRADE_LABELS } from "@homegentic/shared/serviceTypes";
import { MAX_BID_CENTS, validBidCents } from "@homegentic/shared/money";
import { Briefcase, Star, Zap, Clock, ChevronDown, ChevronUp, X, Send, UserCog, PenLine, CheckCircle2, Lock } from "lucide-react";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/Button";
import { LienWaiverUpload } from "@/components/LienWaiverUpload";
import { Badge } from "@/components/Badge";
import { contractorService, ContractorProfile } from "@/services/contractor";
import { quoteService, QuoteRequest, Quote } from "@/services/quote";
import { UsageHistory } from "@/components/UsageHistory";
import { VisitTimesPanel } from "@/components/VisitTimesPanel";
import type { UsageSummary } from "@/services/quoteUsage";
import { jobService, Job } from "@/services/job";
import { useAuthStore } from "@/store/authStore";
import { isNewSince, countNew } from "@/services/notifications";
import toast from "react-hot-toast";
import { V2_COLORS, V2_FONTS, V2_RADIUS, V2_SHADOWS } from "@/theme";
import { useDialog } from "@/hooks/useDialog";
import { useBreakpoint } from "@/hooks/useBreakpoint";
import { ResponsiveGrid } from "@/components/ResponsiveGrid";
import { EarningsView } from "@/components/EarningsView";
import { feeService } from "@/services/fee";
import { paymentService } from "@/services/payment";
import { errorMessage } from "@/services/candid";
import { formatCents, relativeTime } from "@/utils/format";

const UI = {
  ink:      V2_COLORS.ink,
  paper:    V2_COLORS.paper,
  rule:     V2_COLORS.border,
  rust:     V2_COLORS.blue,
  inkLight: V2_COLORS.muted,
  sage:     V2_COLORS.blue,
  amber:    V2_COLORS.muted,
  serif:    V2_FONTS.display,
  mono:     V2_FONTS.body,
};

// ─── Helpers ─────────────────────────────────────────────────────────────────


const URGENCY_COLOR: Record<string, string> = {
  emergency: UI.rust, high: UI.amber, medium: UI.inkLight, low: UI.sage,
};

const URGENCY_BG: Record<string, string> = {
  emergency: V2_COLORS.attentionBg, high: V2_COLORS.attentionBg, medium: UI.paper, low: V2_COLORS.lblue,
};

function urgencyVariant(u: string): "error" | "warning" | "default" | "success" {
  if (u === "emergency") return "error";
  if (u === "high")      return "warning";
  if (u === "low")       return "success";
  return "default";
}

// ─── Submit Quote Modal ───────────────────────────────────────────────────────

interface SubmitModalProps {
  request: QuoteRequest;
  onSubmit: (requestId: string, amountCents: number, days: number, validUntilMs: number) => Promise<void>;
  onClose: () => void;
}

function SubmitQuoteModal({ request, onSubmit, onClose }: SubmitModalProps) {
  const [amount,   setAmount]   = useState("");
  const [timeline, setTimeline] = useState("");
  const [validDays, setValidDays] = useState("30");
  const [loading,  setLoading]  = useState(false);
  const [usage,    setUsage]    = useState<UsageSummary | null>(null);

  // Usage the homeowner chose to share for sizing the job (absent for most requests).
  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => quoteService.getUsage(request.id))
      .then((u) => { if (!cancelled) setUsage(u); })
      .catch(() => { if (!cancelled) setUsage(null); });
    return () => { cancelled = true; };
  }, [request.id]);

  const amountCents = Math.round(parseFloat(amount) * 100);
  // ICPSwap audit F1: the canister refuses a bid above $1,000,000.
  const overMax = amount !== "" && amountCents > MAX_BID_CENTS;
  const canSubmit = amount && validBidCents(amountCents) && timeline && parseInt(timeline) > 0;

  const handleSubmit = async () => {
    setLoading(true);
    try {
      const days         = parseInt(timeline);
      const validUntilMs = Date.now() + parseInt(validDays) * 86_400_000;
      await onSubmit(request.id, amountCents, days, validUntilMs);
      onClose();
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to submit quote"));
    } finally {
      setLoading(false);
    }
  };

  const dialog = useDialog(true, onClose, { label: `Submit quote for ${request.serviceType}` });

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: "1rem" }}
      onClick={onClose}
    >
      <div
        {...dialog}
        style={{ background: V2_COLORS.paper, padding: "1.5rem", maxWidth: "28rem", width: "100%", maxHeight: "90vh", overflowY: "auto", border: `1px solid ${UI.rule}`, borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.modal }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "1.25rem" }}>
          <div>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>
              Submit Quote — {request.id}
            </p>
            <p style={{ fontWeight: 600, fontSize: "0.9rem" }}>{request.serviceType}</p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.2rem", lineHeight: 1.5 }}>
              {request.description.length > 100 ? request.description.slice(0, 100) + "…" : request.description}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", cursor: "pointer", color: UI.inkLight, flexShrink: 0, marginLeft: "0.75rem" }}>
            <X size={16} />
          </button>
        </div>

        {usage && (
          <div style={{ marginBottom: "1.25rem" }}>
            <UsageHistory summary={usage} title="Homeowner's utility usage" />
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
            <div>
              <label className="form-label" htmlFor="quote-price">Your Price ($) *</label>
              <input
                id="quote-price"
                type="number" min="1" max={MAX_BID_CENTS / 100} step="0.01" placeholder="e.g. 850"
                value={amount} onChange={(e) => setAmount(e.target.value)}
                className="form-input"
                aria-invalid={overMax || undefined}
                aria-describedby={overMax ? "quote-price-max" : undefined}
              />
              {overMax && (
                <p id="quote-price-max" role="alert" style={{ fontSize: "0.75rem", color: V2_COLORS.coralText, marginTop: "0.25rem" }}>
                  A quote can be at most $1,000,000.
                </p>
              )}
            </div>
            <div>
              <label className="form-label" htmlFor="quote-timeline">Timeline (days) *</label>
              <input
                id="quote-timeline"
                type="number" min="1" placeholder="e.g. 3"
                value={timeline} onChange={(e) => setTimeline(e.target.value)}
                className="form-input"
              />
            </div>
          </div>

          <div>
            <label className="form-label" htmlFor="quote-valid-for">Quote valid for</label>
            <select id="quote-valid-for" value={validDays} onChange={(e) => setValidDays(e.target.value)} className="form-input">
              <option value="7">7 days</option>
              <option value="14">14 days</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
            </select>
          </div>
        </div>

        <div style={{ display: "flex", gap: "0.75rem", marginTop: "1.25rem" }}>
          <button
            onClick={onClose}
            style={{ flex: 1, padding: "0.6rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", cursor: "pointer", color: UI.inkLight }}
          >
            Cancel
          </button>
          <Button
            loading={loading}
            disabled={!canSubmit}
            onClick={handleSubmit}
            icon={<Send size={13} />}
            style={{ flex: 2 }}
          >
            Send Quote
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── Lead Card ───────────────────────────────────────────────────────────────

interface ContractorStats {
  trustScore:    number;
  jobsCompleted: number;
  reviewCount:   number;
  isVerified:    boolean;
}

interface LeadCardProps {
  request: QuoteRequest;
  alreadyQuoted: boolean;
  isNew: boolean;
  onQuote: (r: QuoteRequest) => void;
  contractorStats: ContractorStats | null;
}

/** Returns an array of human-readable reasons why this request is locked, or [] if open. */
function getLockReasons(req: QuoteRequest, stats: ContractorStats | null): string[] {
  if (!stats || stats.isVerified) return [];
  const reasons: string[] = [];
  if (req.minTrustScore    != null && stats.trustScore    < req.minTrustScore)
    reasons.push(`${Math.round(req.minTrustScore / 20)}★ minimum rating (your score: ${Math.round(stats.trustScore / 20)}★)`);
  if (req.minJobsCompleted != null && stats.jobsCompleted < req.minJobsCompleted)
    reasons.push(`${req.minJobsCompleted} completed jobs required (you have ${stats.jobsCompleted})`);
  if (req.minReviews       != null && stats.reviewCount   < req.minReviews)
    reasons.push(`${req.minReviews} reviews required (you have ${stats.reviewCount})`);
  return reasons;
}

function LeadCard({ request, alreadyQuoted, isNew, onQuote, contractorStats }: LeadCardProps) {
  const [expanded, setExpanded] = useState(false);
  const color = URGENCY_COLOR[request.urgency] ?? UI.inkLight;
  const bg    = URGENCY_BG[request.urgency]    ?? UI.paper;
  const lockReasons = getLockReasons(request, contractorStats);
  const isLocked = lockReasons.length > 0;

  return (
    <div style={{
      border: `1px solid ${request.urgency === "emergency" ? UI.rust : UI.rule}`,
      background: request.urgency === "emergency" ? V2_COLORS.attentionBg : V2_COLORS.paper,
      borderRadius: V2_RADIUS.sm, boxShadow: V2_SHADOWS.card,
    }}>
      {/* Summary row */}
      <div
        style={{ display: "flex", alignItems: "center", gap: "1rem", padding: "1rem 1.25rem", cursor: "pointer" }}
        onClick={() => setExpanded((e) => !e)}
      >
        {/* Urgency stripe */}
        <div style={{ width: "3px", alignSelf: "stretch", background: color, flexShrink: 0 }} />

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.3rem", flexWrap: "wrap" }}>
            <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>{request.serviceType}</span>
            <Badge variant={urgencyVariant(request.urgency)} size="sm">{request.urgency}</Badge>
            {isNew && (
              <span style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.rust, border: `1px solid ${UI.rust}`, padding: "0.1rem 0.4rem" }}>
                New
              </span>
            )}
            {request.status === "quoted" && (
              <span style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.sage, border: `1px solid ${UI.sage}40`, padding: "0.1rem 0.4rem" }}>
                Quotes received
              </span>
            )}
          </div>
          <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.04em", color: UI.inkLight, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {request.description}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexShrink: 0 }}>
          <span style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
            {relativeTime(request.createdAt)}
          </span>
          {expanded ? <ChevronUp size={13} color={UI.inkLight} /> : <ChevronDown size={13} color={UI.inkLight} />}
        </div>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div style={{ borderTop: `1px solid ${UI.rule}`, padding: "1rem 1.25rem", background: bg }}>
          <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.04em", color: UI.ink, lineHeight: 1.7, marginBottom: "1rem" }}>
            {request.description}
          </p>
          <div style={{ display: "flex", gap: "1.5rem", fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginBottom: "1rem" }}>
            <span>Request ID: <strong style={{ color: UI.ink }}>{request.id}</strong></span>
          </div>

          {isLocked ? (
            <div style={{ border: `1px solid ${UI.rule}`, padding: "0.875rem 1rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.375rem", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.5rem" }}>
                <Lock size={11} /> Requirements not met
              </div>
              {lockReasons.map((r) => (
                <p key={r} style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, lineHeight: 1.6 }}>
                  · {r}
                </p>
              ))}
              <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight, marginTop: "0.5rem", lineHeight: 1.5 }}>
                Complete more verified jobs to unlock this request.
              </p>
            </div>
          ) : alreadyQuoted ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", border: `1px solid ${UI.sage}`, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.sage }}>
              Quote submitted
            </div>
          ) : (
            <Button
              onClick={(e) => { e.stopPropagation(); onQuote(request); }}
              icon={<Send size={13} />}
            >
              Submit Quote
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

const SERVICE_TYPES = ["All", ...TRADE_LABELS];

export default function ContractorDashboardPage() {
  const navigate        = useNavigate();
  const { lastLoginAt } = useAuthStore();
  const [profile,       setProfile]       = useState<ContractorProfile | null>(null);
  const [reviewCount,   setReviewCount]   = useState(0);
  const [openRequests,  setOpenRequests]  = useState<QuoteRequest[]>([]);
  const [pendingJobs,   setPendingJobs]   = useState<Job[]>([]);
  const [myBids,        setMyBids]        = useState<Quote[]>([]);
  const [signingJobId,  setSigningJobId]  = useState<string | null>(null);
  // #716: jobs signed in this visit, offered a final lien waiver upload.
  const [justSigned,    setJustSigned]    = useState<Job[]>([]);
  const [verifiedAnim,  setVerifiedAnim]  = useState(false);
  const [submittedIds,  setSubmittedIds]  = useState<Set<string>>(new Set());
  const [filterType,    setFilterType]    = useState("All");
  const [modalRequest,  setModalRequest]  = useState<QuoteRequest | null>(null);
  const [loading,       setLoading]       = useState(true);
  const [showBidHistory, setShowBidHistory] = useState(false);
  const [isPro,         setIsPro]         = useState(false);
  // Contractor Free must save a card for the referral fee before bidding.
  const [needsCard,     setNeedsCard]     = useState(false);
  const { isMobile } = useBreakpoint();

  useEffect(() => {
    Promise.all([
      contractorService.getMyProfile()
        .then((p) => {
          setProfile(p);
          // Fetch review count once we have the profile's principal ID
          if (p?.id) {
            contractorService.getReviewsForContractor(p.id)
              .then((rs) => setReviewCount(rs.length))
              .catch(() => {});
          }
        })
        .catch((e) => console.error("[ContractorDashboard] profile load failed:", e)),
      quoteService.getOpenRequests().then(setOpenRequests).catch((e) => console.error("[ContractorDashboard] open requests load failed:", e)),
      jobService.getJobsPendingMySignature().then(setPendingJobs).catch((e) => console.error("[ContractorDashboard] pending jobs load failed:", e)),
      quoteService.getMyBids().then(setMyBids).catch((e) => console.error("[ContractorDashboard] my bids load failed:", e)),
      paymentService.getMySubscription()
        .then(async (s) => {
          setIsPro(s.tier === "ContractorPro");
          if (s.tier !== "ContractorPro") setNeedsCard((await feeService.getMyReferralCard()) === null);
        })
        .catch(() => {}),
    ]).finally(() => setLoading(false));
  }, []);

  // When "All" is selected, show only requests matching the contractor's specialties.
  // A manually-chosen filter chip narrows to that specific type.
  const filtered = (() => {
    if (filterType !== "All") return openRequests.filter((r) => r.serviceType === filterType);
    if (profile?.specialties?.length) {
      return openRequests.filter((r) => profile.specialties.includes(r.serviceType));
    }
    return openRequests;
  })();

  // Sort: emergency first, then by recency
  const urgencyRank: Record<string, number> = { emergency: 0, high: 1, medium: 2, low: 3 };
  const sorted = [...filtered].sort((a, b) => {
    const uDiff = (urgencyRank[a.urgency] ?? 4) - (urgencyRank[b.urgency] ?? 4);
    if (uDiff !== 0) return uDiff;
    return b.createdAt - a.createdAt;
  });

  const handleSubmitQuote = async (requestId: string, amountCents: number, days: number, validUntilMs: number) => {
    await quoteService.submitQuote(requestId, amountCents, days, validUntilMs);
    setSubmittedIds((prev) => new Set(prev).add(requestId));
    toast.success("Quote sent to homeowner!");
  };

  const handleSignJob = async (jobId: string) => {
    setSigningJobId(jobId);
    try {
      await jobService.verifyJob(jobId);
      const signed = pendingJobs.find((j) => j.id === jobId);
      if (signed && !signed.isDiy) setJustSigned((prev) => [...prev, signed]);
      setPendingJobs((prev) => prev.filter((j) => j.id !== jobId));
      setVerifiedAnim(true);
      setTimeout(() => setVerifiedAnim(false), 2800);
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to sign job"));
    } finally {
      setSigningJobId(null);
    }
  };

  const contractorStats: ContractorStats | null = profile
    ? { trustScore: profile.trustScore, jobsCompleted: profile.jobsCompleted, reviewCount, isVerified: profile.isVerified }
    : null;

  const newLeadsCount   = openRequests.filter((r) => !submittedIds.has(r.id)).length;
  const newSinceLogin   = countNew(openRequests, lastLoginAt);

  const resolvedBids       = myBids.filter((b) => b.status === "accepted" || b.status === "rejected");
  const wonBids            = myBids.filter((b) => b.status === "accepted");
  const winRate            = resolvedBids.length > 0 ? Math.round((wonBids.length / resolvedBids.length) * 100) : null;
  const totalEarningsCents = wonBids.reduce((sum, b) => sum + b.amount, 0);

  return (
    <Layout>
      {/* Job verified celebration overlay */}
      {verifiedAnim && (
        <div style={{
          position: "fixed", inset: 0, zIndex: 9999,
          display: "flex", alignItems: "center", justifyContent: "center",
          background: `rgba(11,13,26,0.45)`, pointerEvents: "none",
        }}>
          <div style={{
            background: UI.paper, border: `2px solid ${UI.sage}`, padding: "2.5rem 3rem",
            textAlign: "center", maxWidth: "22rem", borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.modal,
          }}>
            <CheckCircle2 size={36} color={UI.sage} style={{ marginBottom: "0.75rem" }} />
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.sage, marginBottom: "0.3rem" }}>
              Record Locked On-Chain
            </p>
            <p style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.4rem", lineHeight: 1.1 }}>
              Job Verified
            </p>
            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.5rem" }}>
              The homeowner's HomeGentic Score has been updated.
            </p>
          </div>
        </div>
      )}
      <div style={{ maxWidth: "80rem", margin: "0 auto", padding: "2rem 1.5rem" }}>

        {/* Header */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: "2rem" }}>
          <div>
            <div style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.5rem" }}>
              Overview
            </div>
            <h1 style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "2rem", lineHeight: 1 }}>
              Contractor Dashboard
            </h1>
            {profile?.name && (
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight, marginTop: "0.375rem" }}>
                {profile.name}{profile.specialties?.length ? " · " + profile.specialties.join(", ") : ""}
              </p>
            )}
          </div>
          <div style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
            <button
              onClick={() => navigate("/contractor/profile")}
              style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", padding: "0.5rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, cursor: "pointer" }}
            >
              <UserCog size={12} /> {profile ? "Edit Profile" : "Set Up Profile"}
            </button>
            {profile && (
              <Link
                to="/contractor/jobber"
                style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", padding: "0.5rem 0.875rem", border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, textDecoration: "none" }}
              >
                Import from Jobber
              </Link>
            )}
            {newLeadsCount > 0 && (
              <div style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", border: `1px solid ${UI.rust}`, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.rust, background: V2_COLORS.lblue }}>
                <Zap size={12} /> {newLeadsCount} open lead{newLeadsCount !== 1 ? "s" : ""}
              </div>
            )}
          </div>
        </div>

        {/* Profile setup banner */}
        {!loading && !profile && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", border: `1px solid ${UI.rust}`, background: V2_COLORS.lblue, padding: "1rem 1.25rem", marginBottom: "2rem", flexWrap: "wrap" }}>
            <div>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.2rem" }}>Profile incomplete</p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>Set up your contractor profile to appear in homeowner searches and receive leads.</p>
            </div>
            <button
              onClick={() => navigate("/contractor/profile")}
              style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 1rem", background: UI.rust, color: V2_COLORS.paper, border: "none", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", whiteSpace: "nowrap" }}
            >
              <UserCog size={12} /> Set up now
            </button>
          </div>
        )}

        {/* Stats */}
        <ResponsiveGrid cols={{ mobile: 2, tablet: 4, desktop: 8 }} style={{ borderTop: `1px solid ${UI.rule}`, borderLeft: `1px solid ${UI.rule}`, marginBottom: "2.5rem" }} gap="0">
          {[
            { label: "Open Leads",         value: loading ? "…" : newLeadsCount },
            { label: "New Since Last Visit", value: loading ? "…" : newSinceLogin, alert: newSinceLogin > 0 },
            { label: "Quotes Submitted",   value: submittedIds.size },
            { label: "Pending Signatures", value: loading ? "…" : pendingJobs.length, alert: pendingJobs.length > 0 },
            { label: "Jobs Completed",     value: profile?.jobsCompleted ?? "—" },
            { label: "Win Rate",           value: winRate !== null ? `${winRate}%` : "—", highlight: winRate !== null && winRate >= 50 },
            { label: "Earnings via HG",
              value: loading ? "…" : totalEarningsCents > 0 ? formatCents(totalEarningsCents) : "—",
              highlight: totalEarningsCents > 0,
              hint: "Total value of accepted bids submitted through HomeGentic." },
            { label: "Trust Score", value: profile ? `${profile.trustScore}/100` : "—", accent: true,
              hint: "Composite of verified jobs (40%), review rating (40%), and profile completeness (20%). Improves when homeowners verify your work and leave reviews." },
          ].map((stat) => {
            const isAccent    = !!(stat as any).accent;
            const isAlert     = !!(stat as any).alert;
            const isHighlight = !!(stat as any).highlight;
            const hint        = (stat as any).hint as string | undefined;
            const bg    = isAccent ? UI.ink : isAlert ? V2_COLORS.attentionBg : isHighlight ? V2_COLORS.lblue : V2_COLORS.paper;
            const color = isAccent ? "#9CA0AE" : isAlert ? UI.rust : isHighlight ? UI.sage : UI.inkLight;
            const valColor = isAccent ? V2_COLORS.paper : isAlert ? UI.rust : isHighlight ? UI.sage : UI.ink;
            return (
              <div key={stat.label} style={{ padding: "1.5rem", borderRight: `1px solid ${UI.rule}`, borderBottom: `1px solid ${UI.rule}`, background: bg, position: "relative" }}>
                <div style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.12em", textTransform: "uppercase", color, marginBottom: "0.625rem", display: "flex", alignItems: "center", gap: "0.375rem" }}>
                  {stat.label}
                  {hint && (
                    <span
                      title={hint}
                      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: "13px", height: "13px", borderRadius: "50%", border: `1px solid ${color}`, fontSize: "0.55rem", cursor: "help", flexShrink: 0 }}
                    >
                      ?
                    </span>
                  )}
                </div>
                <div style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "2rem", lineHeight: 1, color: valColor }}>
                  {stat.value}
                </div>
              </div>
            );
          })}
        </ResponsiveGrid>

        {!loading && profile && needsCard && (
          <div data-testid="referral-card-needed" style={{ border: `1px solid ${V2_COLORS.amberBorder}`, background: V2_COLORS.amberBg, padding: "0.875rem 1rem", marginBottom: "1.5rem", fontFamily: V2_FONTS.body, fontSize: "0.8rem", color: V2_COLORS.amberText, lineHeight: 1.55 }}>
            <strong>Save a card before you bid.</strong> On Contractor Free each bid a homeowner accepts carries a 3% referral fee ($20 minimum), charged once the job is verified.{" "}
            <Link to="/settings?tab=subscription" style={{ color: V2_COLORS.blue }}>Save a card</Link>
          </div>
        )}

        {!loading && profile && <EarningsView bids={myBids} isPro={isPro} />}

        {/* Two-column layout */}
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 320px", gap: "1.5rem", alignItems: "start" }}>

          {/* Pending Signatures */}
          <div>
            {justSigned.length > 0 && (
              <div style={{ marginBottom: "2rem" }}>
                <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.75rem" }}>
                  Just signed
                </p>
                {justSigned.map((job) => (
                  <div key={job.id} style={{ background: V2_COLORS.paper, padding: "1.25rem", borderRadius: V2_RADIUS.sm, boxShadow: V2_SHADOWS.card, marginBottom: "1rem" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
                      <p style={{ fontWeight: 600, fontSize: "0.875rem", margin: 0 }}>
                        {job.serviceType} · {job.date}
                      </p>
                      <Button size="sm" variant="ghost" onClick={() => setJustSigned((prev) => prev.filter((j) => j.id !== job.id))}>
                        Done
                      </Button>
                    </div>
                    <LienWaiverUpload jobId={job.id} />
                  </div>
                ))}
              </div>
            )}
            {pendingJobs.length > 0 && (
              <div style={{ marginBottom: "2rem" }}>
                <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.75rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
                  <PenLine size={12} /> Awaiting your signature ({pendingJobs.length})
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                  {pendingJobs.map((job) => (
                    <div key={job.id} style={{ background: V2_COLORS.paper, padding: "1.25rem", borderLeft: `3px solid ${UI.rust}`, borderRadius: V2_RADIUS.sm, boxShadow: V2_SHADOWS.card }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                        <div>
                          <p style={{ fontWeight: 600, fontSize: "0.875rem", marginBottom: "0.125rem" }}>{job.serviceType}</p>
                          <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight }}>
                            {job.date} · ${(job.amount / 100).toLocaleString()}
                          </p>
                          {job.description && (
                            <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.375rem", lineHeight: 1.5 }}>
                              {job.description.length > 120 ? job.description.slice(0, 120) + "…" : job.description}
                            </p>
                          )}
                        </div>
                        <Button
                          loading={signingJobId === job.id}
                          onClick={() => handleSignJob(job.id)}
                          icon={<CheckCircle2 size={13} />}
                          size="sm"
                        >
                          Sign Job
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Leads feed */}
            {/* Filter bar */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "1rem", flexWrap: "wrap", gap: "0.5rem" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
                Open Requests
              </p>
              <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                {SERVICE_TYPES.map((t) => (
                  <button
                    key={t}
                    onClick={() => setFilterType(t)}
                    style={{
                      padding: "0.35rem 0.75rem",
                      fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase",
                      border: "none", cursor: "pointer",
                      background: filterType === t ? UI.ink : V2_COLORS.paper,
                      color:      filterType === t ? V2_COLORS.paper : UI.inkLight,
                      borderRadius: V2_RADIUS.sm,
                    }}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div style={{ textAlign: "center", padding: "3rem" }}><div className="spinner-lg" /></div>
            ) : sorted.length === 0 ? (
              <div style={{ border: `1px dashed ${UI.rule}`, padding: "3rem", textAlign: "center" }}>
                <Briefcase size={32} color={UI.rule} style={{ margin: "0 auto 0.75rem" }} />
                <p style={{ fontFamily: UI.serif, fontWeight: 700, marginBottom: "0.375rem" }}>No open requests</p>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>
                  {filterType !== "All" ? `No open ${filterType} requests right now.` : "No open requests at the moment."}
                </p>
                {filterType !== "All" && (
                  <button
                    onClick={() => setFilterType("All")}
                    style={{ marginTop: "0.75rem", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.rust, background: "none", border: "none", cursor: "pointer", textDecoration: "underline", textUnderlineOffset: "3px" }}
                  >
                    Show all trades
                  </button>
                )}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                {sorted.map((req) => (
                  <LeadCard
                    key={req.id}
                    request={req}
                    alreadyQuoted={submittedIds.has(req.id)}
                    isNew={isNewSince(req.createdAt, lastLoginAt)}
                    onQuote={setModalRequest}
                    contractorStats={contractorStats}
                  />
                ))}
              </div>
            )}
          {/* Visit times on won jobs */}
          {wonBids.length > 0 && (
            <div style={{ marginTop: "2rem" }}>
              <h2 style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, fontWeight: 600, borderBottom: `1px solid ${UI.rule}`, padding: "0.625rem 0", margin: "0 0 0.25rem" }}>
                Schedule visits ({wonBids.length})
              </h2>
              {[...wonBids].sort((a, b) => b.createdAt - a.createdAt).map((bid) => (
                <div key={bid.id} style={{ marginBottom: "1rem" }}>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.7rem", color: UI.ink, margin: "0.75rem 0 0" }}>
                    Request {bid.requestId} · ${(bid.amount / 100).toLocaleString()}
                  </p>
                  <VisitTimesPanel quoteId={bid.id} role="contractor" />
                </div>
              ))}
            </div>
          )}
          {/* Bid History */}
          {myBids.length > 0 && (
            <div style={{ marginTop: "2rem" }}>
              <button
                onClick={() => setShowBidHistory((v) => !v)}
                style={{ display: "flex", alignItems: "center", gap: "0.5rem", width: "100%", background: "none", border: "none", borderBottom: `1px solid ${UI.rule}`, padding: "0.625rem 0", cursor: "pointer", marginBottom: "0.75rem" }}
              >
                <span style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, flex: 1, textAlign: "left" }}>
                  Bid History ({myBids.length})
                </span>
                {showBidHistory ? <ChevronUp size={13} color={UI.inkLight} /> : <ChevronDown size={13} color={UI.inkLight} />}
              </button>
              {showBidHistory && (
                <div style={{ border: `1px solid ${UI.rule}`, overflow: "hidden", borderRadius: V2_RADIUS.card }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: UI.mono, fontSize: "0.6rem" }}>
                    <thead>
                      <tr style={{ background: UI.paper }}>
                        {["Request ID", "Amount", "Timeline", "Submitted", "Status"].map((h) => (
                          <th key={h} style={{ padding: "0.5rem 0.875rem", textAlign: "left", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, borderBottom: `1px solid ${UI.rule}`, fontWeight: 600 }}>
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...myBids].sort((a, b) => b.createdAt - a.createdAt).map((bid, i) => {
                        const statusColor = bid.status === "accepted" ? UI.sage : bid.status === "rejected" ? UI.rust : UI.inkLight;
                        const statusBg    = bid.status === "accepted" ? V2_COLORS.lblue : bid.status === "rejected" ? V2_COLORS.attentionBg : V2_COLORS.paper;
                        return (
                          <tr key={bid.id} style={{ background: i % 2 === 0 ? V2_COLORS.paper : UI.paper, borderBottom: `1px solid ${UI.rule}` }}>
                            <td style={{ padding: "0.625rem 0.875rem", color: UI.ink }}>{bid.requestId}</td>
                            <td style={{ padding: "0.625rem 0.875rem", color: UI.ink, fontWeight: 600 }}>${(bid.amount / 100).toLocaleString()}</td>
                            <td style={{ padding: "0.625rem 0.875rem", color: UI.inkLight }}>{bid.timeline}d</td>
                            <td style={{ padding: "0.625rem 0.875rem", color: UI.inkLight }}>{relativeTime(bid.createdAt)}</td>
                            <td style={{ padding: "0.625rem 0.875rem" }}>
                              <span style={{ display: "inline-block", padding: "0.15rem 0.5rem", background: statusBg, color: statusColor, border: `1px solid ${statusColor}40`, letterSpacing: "0.08em", textTransform: "uppercase", fontSize: "0.55rem", fontWeight: 700 }}>
                                {bid.status}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          </div>

          {/* Sidebar: Trust Score */}
          <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper, borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.card }}>
            <div style={{ padding: "1rem 1.25rem", borderBottom: `1px solid ${UI.rule}` }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight }}>
                Trust Score
              </p>
            </div>
            <div style={{ padding: "1.5rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "1.25rem", marginBottom: "1.25rem" }}>
                <div style={{
                  width: "4.5rem", height: "4.5rem", border: `3px solid ${UI.rust}`,
                  display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", flexShrink: 0,
                }}>
                  <span style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.4rem", lineHeight: 1 }}>
                    {profile?.trustScore ?? "—"}
                  </span>
                  <span style={{ fontFamily: UI.mono, fontSize: "0.5rem", color: UI.inkLight }}>/100</span>
                </div>
                <div>
                  {profile?.isVerified && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem", fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.sage, border: `1px solid ${UI.sage}40`, padding: "0.15rem 0.4rem", marginBottom: "0.375rem" }}>
                      Verified contractor
                    </div>
                  )}
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, lineHeight: 1.5 }}>
                    Score is based on jobs completed, ratings, and response rate.
                  </p>
                </div>
              </div>

              {[
                { label: "Jobs Completed", val: profile?.jobsCompleted ?? 0, max: 200 },
                { label: "Rating",         val: ((profile as any)?.rating ?? 0) * 20, max: 100, display: `${(profile as any)?.rating ?? 0}/5.0` },
                { label: "Response Rate",  val: 94, max: 100, display: "94%" },
                { label: "Win Rate",       val: winRate ?? 0, max: 100, display: winRate !== null ? `${winRate}%` : "—", sage: true },
              ].map((item) => (
                <div key={item.label} style={{ marginBottom: "0.75rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.3rem" }}>
                    <span>{item.label}</span>
                    <span>{item.display ?? item.val}</span>
                  </div>
                  <div style={{ height: "3px", background: UI.rule }}>
                    <div style={{ height: "3px", background: (item as any).sage ? UI.sage : UI.rust, width: `${Math.min((item.val / item.max) * 100, 100)}%` }} />
                  </div>
                </div>
              ))}

              {profile?.serviceArea && (
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.5rem" }}>
                  {profile.serviceArea}
                </p>
              )}
              {profile?.bio && (
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.5rem", lineHeight: 1.6, borderTop: `1px solid ${UI.rule}`, paddingTop: "0.75rem" }}>
                  {profile.bio.length > 120 ? profile.bio.slice(0, 120) + "…" : profile.bio}
                </p>
              )}
              {!profile && (
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, marginTop: "0.75rem", lineHeight: 1.6 }}>
                  Complete your contractor profile to start receiving leads.
                </p>
              )}
            </div>

            {/* Tips */}
            <div style={{ borderTop: `1px solid ${UI.rule}`, padding: "1rem 1.25rem" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.75rem" }}>
                Tips to win jobs
              </p>
              {[
                { icon: <Clock size={11} />, text: "Respond within 2 hours — fast quotes win." },
                { icon: <Star  size={11} />, text: "Include a brief note with your quote." },
                { icon: <Briefcase size={11} />, text: "Emergency leads pay 30–50% more." },
                { icon: <UserCog size={11} />, text: "Share your portfolio link with a homeowner so they can invite you to sign a specific job — no cold outreach needed." },
              ].map((tip, i) => (
                <div key={i} style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start", marginBottom: "0.625rem" }}>
                  <span style={{ color: UI.rust, flexShrink: 0, marginTop: "0.1rem" }}>{tip.icon}</span>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, lineHeight: 1.5 }}>{tip.text}</p>
                </div>
              ))}
            </div>

            {/* Portfolio share link */}
            {profile && (
              <div style={{ borderTop: `1px solid ${UI.rule}`, padding: "1rem 1.25rem" }}>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.5rem" }}>
                  Get Invited to Jobs
                </p>
                <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight, lineHeight: 1.5, marginBottom: "0.625rem" }}>
                  Send homeowners your profile link — they can invite you directly to sign a job or submit a bid without you needing to wait for the leads feed.
                </p>
                <button
                  onClick={() => {
                    const url = `${window.location.origin}/contractor/${profile.id}`;
                    navigator.clipboard.writeText(url).then(() => toast.success("Profile link copied — send it to any homeowner"));
                  }}
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.375rem", padding: "0.5rem 0.875rem", border: `1px solid ${UI.rust}`, background: V2_COLORS.lblue, fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.rust, cursor: "pointer", fontWeight: 700 }}
                >
                  Copy Profile Link
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {modalRequest && (
        <SubmitQuoteModal
          request={modalRequest}
          onSubmit={handleSubmitQuote}
          onClose={() => setModalRequest(null)}
        />
      )}
    </Layout>
  );
}
