import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, CheckCircle, Clock, XCircle } from "lucide-react";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/Button";
import { Badge } from "@/components/Badge";
import { quoteService, QuoteRequest, Quote } from "@/services/quote";
import { contractorService, type LicenseCheck } from "@/services/contractor";
import { LicenseCheckBadge } from "@/components/LicenseCheck";
import { NegotiationPanel } from "@/components/NegotiationPanel";
import { UsageHistory } from "@/components/UsageHistory";
import { VisitTimesPanel } from "@/components/VisitTimesPanel";
import { PayJobPanel } from "@/components/JobPaymentPanels";
import { AgentSentNote } from "@/components/ContractorAgents";
import { getAgentActivity, type AgentActivity } from "@/services/contractorAgents";
import type { UsageSummary } from "@/services/quoteUsage";
import { useAuthStore } from "@/store/authStore";
import toast from "react-hot-toast";
import { V2_COLORS, V2_FONTS, V2_RADIUS, V2_SHADOWS } from "@/theme";
import { useDialog } from "@/hooks/useDialog";
import { errorMessage } from "@/services/candid";

/** Bids are stored in cents; show whole dollars. */
const usdWhole = (cents: number) => "$" + Math.round(cents / 100).toLocaleString("en-US");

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

export default function QuoteDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [request,            setRequest]            = useState<QuoteRequest | null>(null);
  const [quotes,             setQuotes]             = useState<Quote[]>([]);
  const [contractorNames,    setContractorNames]    = useState<Record<string, string>>({});
  const [contractorScores,   setContractorScores]   = useState<Record<string, number>>({});
  const [contractorVerified, setContractorVerified] = useState<Record<string, boolean>>({});
  const [licenseChecks,      setLicenseChecks]      = useState<Record<string, LicenseCheck>>({});
  const [agentActivity,      setAgentActivity]      = useState<Record<string, AgentActivity>>({});
  const [loading,            setLoading]            = useState(true);
  const [accepting,          setAccepting]          = useState<string | null>(null);
  const [pendingAccept,      setPendingAccept]      = useState<Quote | null>(null);
  const [acceptedQuote,      setAcceptedQuote]      = useState<Quote | null>(null);
  const [showCancelModal,    setShowCancelModal]    = useState(false);
  const [cancelling,         setCancelling]         = useState(false);
  const [usage,              setUsage]              = useState<UsageSummary | null>(null);
  const [stoppingUsage,      setStoppingUsage]      = useState(false);
  const cancelDialog = useDialog(showCancelModal, cancelling ? undefined : () => setShowCancelModal(false), { label: "Cancel quote request", role: "alertdialog" });
  const acceptDialog = useDialog(!!pendingAccept, accepting ? undefined : () => setPendingAccept(null), { label: "Confirm acceptance", role: "alertdialog" });
  const { principal } = useAuthStore();

  useEffect(() => {
    if (!id) return;
    Promise.all([quoteService.getRequest(id), quoteService.getQuotesForRequest(id)])
      .then(async ([req, qs]) => {
        setRequest(req ?? null);
        setQuotes(qs);
        const names: Record<string, string> = {};
        const scores: Record<string, number> = {};
        const verified: Record<string, boolean> = {};
        const checks: Record<string, LicenseCheck> = {};
        await Promise.all(qs.map(async (q) => {
          const profile = await contractorService.getContractor(q.contractor).catch(() => null);
          names[q.contractor]    = profile?.name ?? null!;
          scores[q.contractor]   = profile?.trustScore ?? 0;
          verified[q.contractor] = profile?.isVerified ?? false;
          const check = profile?.licenseNumber ? await contractorService.getLicenseCheck(q.contractor).catch(() => null) : null;
          if (check) checks[q.contractor] = check;
        }));
        setContractorNames(names);
        setContractorScores(scores);
        setContractorVerified(verified);
        setLicenseChecks(checks);
        // Which quotes or visit offers a contractor's AI agent sent (labelled below).
        setAgentActivity(await getAgentActivity(qs.map((q) => q.id)).catch(() => ({})));
      })
      .catch((err) => toast.error(errorMessage(err, "Couldn't load this quote request")))
      .finally(() => setLoading(false));
  }, [id]);

  const lowestAmount  = quotes.length > 0 ? Math.min(...quotes.map((q) => q.amount)) : 0;
  const highestAmount = quotes.length > 0 ? Math.max(...quotes.map((q) => q.amount)) : 0;

  // "Best Value" = best composite of (low price rank + high trust score rank)
  const bestValueId = React.useMemo(() => {
    if (quotes.length < 2) return null;
    const maxAmt   = Math.max(...quotes.map((q) => q.amount));
    const minAmt   = Math.min(...quotes.map((q) => q.amount));
    const maxScore = Math.max(...quotes.map((q) => contractorScores[q.contractor] ?? 0));
    const scored   = quotes.map((q) => {
      const priceRank = maxAmt === minAmt ? 0 : (maxAmt - q.amount) / (maxAmt - minAmt);
      const trustRank = maxScore > 0 ? (contractorScores[q.contractor] ?? 0) / maxScore : 0;
      return { id: q.id, composite: priceRank * 0.55 + trustRank * 0.45 };
    });
    return scored.sort((a, b) => b.composite - a.composite)[0]?.id ?? null;
  }, [quotes, contractorScores]);

  const handleAccept = async () => {
    if (!pendingAccept) return;
    setAccepting(pendingAccept.id);
    try {
      await quoteService.accept(pendingAccept.id);
      setAcceptedQuote(pendingAccept);
      setPendingAccept(null);
      setQuotes((prev) => prev.map((q) => q.id === pendingAccept.id ? { ...q, status: "accepted" } : { ...q, status: q.status === "pending" ? "rejected" : q.status }));
      toast.success("Quote accepted — contractor has been notified.");
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to accept quote"));
      setPendingAccept(null);
    } finally {
      setAccepting(null);
    }
  };

  const handleCancel = async () => {
    if (!request) return;
    setCancelling(true);
    try {
      await quoteService.cancel(request.id);
      setRequest((r) => r ? { ...r, status: "cancelled" } : r);
      setShowCancelModal(false);
      toast.success("Request cancelled — contractors who bid have been notified.");
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to cancel request"));
    } finally {
      setCancelling(false);
    }
  };

  const isOwner = request?.homeowner === (principal ?? "local");
  const canCancel = isOwner && (request?.status === "open" || request?.status === "quoted");

  // The requester sees what they're sharing with contractors, and can stop.
  useEffect(() => {
    if (!isOwner || !request) return;
    let cancelled = false;
    Promise.resolve().then(() => quoteService.getUsage(request.id))
      .then((u) => { if (!cancelled) setUsage(u); })
      .catch(() => { if (!cancelled) setUsage(null); });
    return () => { cancelled = true; };
  }, [isOwner, request]);

  const handleStopSharing = async () => {
    if (!request) return;
    setStoppingUsage(true);
    try {
      await quoteService.removeUsage(request.id);
      setUsage(null);
      toast.success("Contractors can no longer see your usage");
    } catch (err: any) {
      toast.error(errorMessage(err, "Failed to stop sharing"));
    } finally {
      setStoppingUsage(false);
    }
  };

  if (loading) {
    return (
      <Layout>
        <div style={{ display: "flex", justifyContent: "center", padding: "4rem" }}>
          <div className="spinner-lg" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div style={{ maxWidth: "48rem", margin: "0 auto", padding: "2rem 1.5rem" }}>

        <button
          onClick={() => navigate(-1)}
          style={{ display: "flex", alignItems: "center", gap: "0.375rem", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, background: "none", border: "none", cursor: "pointer", padding: 0, marginBottom: "1.5rem" }}
        >
          <ArrowLeft size={14} /> Back
        </button>

        <div style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.18em", textTransform: "uppercase", color: UI.rust, marginBottom: "0.5rem" }}>
          Quotes
        </div>
        <h1 style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.75rem", lineHeight: 1, marginBottom: "1.5rem" }}>
          Quote Responses
        </h1>

        {/* Request summary */}
        {request && (
          <div style={{ border: `1px solid ${request.status === "cancelled" ? "#C94C2E" : UI.rule}`, background: V2_COLORS.paper, padding: "1.25rem", marginBottom: "1.5rem", borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.card }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem" }}>
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.625rem", marginBottom: "0.25rem", flexWrap: "wrap" }}>
                  <p style={{ fontWeight: 500 }}>{request.serviceType}</p>
                  {request.status === "cancelled" && (
                    <span style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "#C94C2E", border: "1px solid #C94C2E40", padding: "0.1rem 0.375rem" }}>
                      Cancelled
                    </span>
                  )}
                </div>
                <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight, fontWeight: 300 }}>{request.description}</p>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "0.5rem" }}>
                <Badge variant={
                  request.urgency === "low" ? "success"
                  : request.urgency === "medium" ? "warning"
                  : "error"
                }>{request.urgency}</Badge>
                {canCancel && (
                  <button
                    onClick={() => setShowCancelModal(true)}
                    style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase", color: "#C94C2E", background: "none", border: "1px solid #C94C2E40", padding: "0.2rem 0.625rem", cursor: "pointer" }}
                  >
                    Cancel Request
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {usage && (
          <div style={{ marginBottom: "1.5rem" }}>
            <UsageHistory
              summary={usage}
              title="Usage shared with contractors"
              onStopSharing={handleStopSharing}
              stopping={stoppingUsage}
            />
          </div>
        )}

        {/* Negotiation analysis panel — opt-in required */}
        {quotes.length > 0 && request && (
          <NegotiationPanel
            request={request}
            quotes={quotes}
            zip={(request as any).zip ?? ""}
          />
        )}

        {/* Post-accept success banner */}
        {acceptedQuote && (
          <div style={{ border: `1px solid ${UI.sage}`, background: V2_COLORS.lblue, padding: "1.25rem 1.5rem", marginBottom: "1.5rem" }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
                  <CheckCircle size={14} color={UI.sage} />
                  <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.sage, fontWeight: 600 }}>
                    Quote Accepted
                  </p>
                </div>
                <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, lineHeight: 1.5 }}>
                  {contractorNames[acceptedQuote.contractor] ?? "Contractor"} · {usdWhole(acceptedQuote.amount)} · {acceptedQuote.timeline}d timeline
                </p>
              </div>
              <Button
                icon={<CheckCircle size={13} />}
                onClick={() => navigate("/jobs/new", { state: { prefill: {
                  serviceType:    request?.serviceType,
                  contractorName: contractorNames[acceptedQuote.contractor],
                  amount:         String((acceptedQuote.amount / 100).toFixed(2)),
                } }})}
                size="sm"
              >
                Log This Job
              </Button>
            </div>
          </div>
        )}

        {/* Quotes */}
        {quotes.length === 0 ? (
          <div style={{ border: `1px solid ${UI.rule}`, background: V2_COLORS.paper }}>
            <div style={{ padding: "2rem", textAlign: "center", borderBottom: `1px solid ${UI.rule}` }}>
              <Clock size={32} color={UI.rule} style={{ margin: "0 auto 0.75rem" }} />
              <p style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1.125rem", marginBottom: "0.375rem" }}>Waiting for quotes</p>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight }}>
                Your request has been sent to contractors in your area. Most requests receive their first bid within 24–48 hours.
              </p>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderBottom: `1px solid ${UI.rule}` }}>
              {[
                { step: "1", label: "Request sent", detail: "Contractors notified", done: true },
                { step: "2", label: "Reviewing details", detail: "~0–12 hours", done: false },
                { step: "3", label: "Quotes arrive", detail: "Usually 24–48 hours", done: false },
              ].map((s, i) => (
                <div key={i} style={{ padding: "1rem", borderRight: i < 2 ? `1px solid ${UI.rule}` : undefined, display: "flex", flexDirection: "column", alignItems: "center", gap: "0.375rem", textAlign: "center" }}>
                  <div style={{ width: 28, height: 28, borderRadius: "50%", background: s.done ? UI.sage : UI.rule, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {s.done ? <CheckCircle size={15} color="#fff" /> : <span style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: V2_COLORS.paper }}>{s.step}</span>}
                  </div>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", fontWeight: 600, color: s.done ? UI.ink : UI.inkLight, letterSpacing: "0.04em" }}>{s.label}</p>
                  <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight }}>{s.detail}</p>
                </div>
              ))}
            </div>
            <div style={{ padding: "1rem 1.5rem", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight }}>In the meantime, you can hand-pick a contractor.</p>
              <Button variant="outline" size="sm" icon={<ArrowRight size={13} />} onClick={() => navigate("/contractors")}>
                Browse Contractors
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
            {/* Bid comparison summary */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderTop: `1px solid ${UI.rule}`, borderLeft: `1px solid ${UI.rule}` }}>
              {[
                { label: "Bids Received",  value: String(quotes.length) },
                { label: "Bid Range",      value: lowestAmount === highestAmount ? usdWhole(lowestAmount) : `${usdWhole(lowestAmount)} – ${usdWhole(highestAmount)}` },
                { label: "Spread",         value: lowestAmount === highestAmount ? "—" : usdWhole(highestAmount - lowestAmount) },
              ].map((s) => (
                <div key={s.label} style={{ padding: "0.875rem 1rem", borderRight: `1px solid ${UI.rule}`, borderBottom: `1px solid ${UI.rule}`, background: V2_COLORS.paper }}>
                  <div style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.375rem" }}>{s.label}</div>
                  <div style={{ fontFamily: UI.serif, fontWeight: 700, fontSize: "1.125rem", lineHeight: 1 }}>{s.value}</div>
                </div>
              ))}
            </div>

            {quotes
              .sort((a, b) => a.amount - b.amount)
              .map((quote) => {
                const isLowest    = quote.amount === lowestAmount;
                const isBestValue = quote.id === bestValueId;
                const trustScore  = contractorScores[quote.contractor] ?? 0;
                const isVerified  = contractorVerified[quote.contractor] ?? false;
                const label       = isBestValue ? "Best Value" : isLowest ? "Lowest Quote" : null;
                const labelColor  = isBestValue ? V2_COLORS.ink : UI.sage;
                const borderColor = isBestValue ? V2_COLORS.ink : isLowest ? UI.sage : UI.rule;

                return (
                  <div key={quote.id} style={{ border: `1px solid ${borderColor}`, background: V2_COLORS.paper, padding: "1.25rem", position: "relative", borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.card }}>
                    {label && (
                      <div style={{ position: "absolute", top: "-1px", left: "1rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
                        <div style={{
                          background: labelColor, color: V2_COLORS.paper,
                          fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.1em", textTransform: "uppercase",
                          padding: "0.2rem 0.625rem",
                        }}>
                          {label}
                        </div>
                        {isBestValue && (
                          <span style={{ fontFamily: UI.mono, fontSize: "0.55rem", color: UI.inkLight, letterSpacing: "0.04em" }}>
                            Best balance of price and trust score
                          </span>
                        )}
                      </div>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem", marginTop: label ? "0.75rem" : 0 }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.25rem" }}>
                          <p style={{ fontWeight: 500 }}>
                            {contractorNames[quote.contractor] ?? `${quote.contractor.slice(0, 10)}…`}
                          </p>
                          {isVerified && (
                            <span style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.sage, border: `1px solid ${UI.sage}40`, padding: "0.1rem 0.375rem" }}>
                              ✓ Verified
                            </span>
                          )}
                        </div>
                        <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.06em", color: UI.inkLight }}>
                          <Clock size={11} style={{ display: "inline", marginRight: "0.25rem" }} />
                          {quote.timeline} day{quote.timeline !== 1 ? "s" : ""} to complete
                        </p>
                        {trustScore > 0 && (
                          <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", letterSpacing: "0.06em", color: UI.inkLight, marginTop: "0.25rem" }}>
                            Trust Score: <strong style={{ color: UI.ink }}>{trustScore}/100</strong>
                          </p>
                        )}
                        {agentActivity[quote.id]?.quoteSentBy && (
                          <AgentSentNote businessName={contractorNames[quote.contractor]} stamp={agentActivity[quote.id].quoteSentBy!} />
                        )}
                        {licenseChecks[quote.contractor] && (
                          <div style={{ marginTop: "0.4rem", maxWidth: "28rem" }}><LicenseCheckBadge check={licenseChecks[quote.contractor]} confirmed={isVerified} /></div>
                        )}
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <p style={{ fontFamily: UI.serif, fontWeight: 900, fontSize: "1.75rem", lineHeight: 1, color: isBestValue ? V2_COLORS.ink : isLowest ? UI.sage : UI.ink }}>
                          {usdWhole(quote.amount)}
                        </p>
                      </div>
                    </div>
                    {quote.status === "accepted" ? (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem", padding: "0.625rem", border: `1px solid ${UI.sage}`, color: UI.sage, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase" }}>
                        <CheckCircle size={13} /> Accepted
                      </div>
                    ) : null}
                    {quote.status === "accepted" && isOwner && (
                      <>
                        {agentActivity[quote.id]?.visitOfferedBy && (
                          <AgentSentNote what="visit" businessName={contractorNames[quote.contractor]} stamp={agentActivity[quote.id].visitOfferedBy!} />
                        )}
                        <VisitTimesPanel quoteId={quote.id} role="homeowner" otherName={contractorNames[quote.contractor]} />
                        <PayJobPanel
                          quoteId={quote.id}
                          requestId={quote.requestId}
                          contractor={quote.contractor}
                          bidCents={quote.amount}
                          contractorName={contractorNames[quote.contractor]}
                        />
                      </>
                    )}
                    {quote.status === "accepted" ? null : quote.status === "rejected" ? (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "0.625rem", color: UI.inkLight, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", opacity: 0.5 }}>
                        Not selected
                      </div>
                    ) : request?.status === "cancelled" ? (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem", padding: "0.625rem", color: "#C94C2E", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase", opacity: 0.6 }}>
                        <XCircle size={13} /> Request cancelled
                      </div>
                    ) : quoteService.isQuoteExpired(quote) ? (
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.5rem", padding: "0.625rem", color: UI.inkLight, fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.1em", textTransform: "uppercase" }}>
                        Expired {new Date(quote.validUntil).toLocaleDateString()}
                      </div>
                    ) : (
                      <Button
                        loading={accepting === quote.id}
                        onClick={() => setPendingAccept(quote)}
                        variant={isBestValue || isLowest ? "primary" : "outline"}
                        icon={<CheckCircle size={14} />}
                        style={{ width: "100%" }}
                      >
                        {isBestValue ? "Accept — Recommended" : isLowest ? "Accept — Lowest Price" : "Accept This Quote"}
                      </Button>
                    )}
                  </div>
                );
              })}
          </div>
        )}
      </div>

      {/* Cancel confirmation modal */}
      {showCancelModal && (
        <div
          onClick={() => setShowCancelModal(false)}
          style={{ position: "fixed", inset: 0, background: `rgba(46,37,64,0.6)`, display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: "1.5rem" }}
        >
          <div
            {...cancelDialog}
            onClick={(e) => e.stopPropagation()}
            style={{ background: V2_COLORS.paper, border: `1px solid #C94C2E40`, maxWidth: "28rem", width: "100%", padding: "0", borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.modal }}
          >
            <div style={{ padding: "1.25rem 1.5rem", borderBottom: `1px solid ${UI.rule}`, background: UI.paper }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "#C94C2E", fontWeight: 600 }}>
                Cancel quote request
              </p>
            </div>
            <div style={{ padding: "1.5rem", display: "flex", flexDirection: "column", gap: "1rem" }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", color: UI.inkLight, lineHeight: 1.6 }}>
                This will cancel the request and notify any contractors who have already submitted bids. This action cannot be undone.
              </p>
              <div style={{ display: "flex", gap: "0.75rem" }}>
                <Button
                  loading={cancelling}
                  onClick={handleCancel}
                  icon={<XCircle size={13} />}
                  style={{ flex: 1, background: "#C94C2E", borderColor: "#C94C2E" }}
                >
                  Confirm Cancel
                </Button>
                <button
                  onClick={() => setShowCancelModal(false)}
                  style={{ padding: "0.5rem 1.25rem", border: `1px solid ${UI.rule}`, background: "none", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.inkLight, cursor: "pointer" }}
                >
                  Keep Request
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Accept quote confirmation modal */}
      {pendingAccept && (
        <div
          onClick={() => setPendingAccept(null)}
          style={{ position: "fixed", inset: 0, background: `rgba(46,37,64,0.6)`, display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: "1.5rem" }}
        >
          <div
            {...acceptDialog}
            onClick={(e) => e.stopPropagation()}
            style={{ background: V2_COLORS.paper, border: `1px solid ${UI.rule}`, maxWidth: "28rem", width: "100%", padding: "0", borderRadius: V2_RADIUS.card, boxShadow: V2_SHADOWS.modal }}
          >
            <div style={{ padding: "1.25rem 1.5rem", borderBottom: `1px solid ${UI.rule}`, background: UI.paper }}>
              <p style={{ fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase", color: UI.ink, fontWeight: 600 }}>
                Confirm acceptance
              </p>
            </div>
            <div style={{ padding: "1.5rem", display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", borderTop: `1px solid ${UI.rule}`, borderLeft: `1px solid ${UI.rule}` }}>
                {[
                  { label: "Contractor",  value: contractorNames[pendingAccept.contractor] ?? "—" },
                  { label: "Amount",      value: usdWhole(pendingAccept.amount) },
                  { label: "Timeline",    value: `${pendingAccept.timeline}d` },
                ].map((r) => (
                  <div key={r.label} style={{ padding: "0.75rem", borderRight: `1px solid ${UI.rule}`, borderBottom: `1px solid ${UI.rule}` }}>
                    <p style={{ fontFamily: UI.mono, fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", color: UI.inkLight, marginBottom: "0.25rem" }}>{r.label}</p>
                    <p style={{ fontSize: "0.875rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.value}</p>
                  </div>
                ))}
              </div>
              <p style={{ fontFamily: UI.mono, fontSize: "0.6rem", color: UI.inkLight, lineHeight: 1.5 }}>
                Accepting this quote closes the request and notifies the contractor. Other bids will be marked as not selected.
              </p>
              <div style={{ display: "flex", gap: "0.75rem" }}>
                <Button
                  loading={!!accepting}
                  onClick={handleAccept}
                  icon={<CheckCircle size={13} />}
                  style={{ flex: 1 }}
                >
                  Confirm Accept
                </Button>
                <button
                  onClick={() => setPendingAccept(null)}
                  style={{ padding: "0.5rem 1.25rem", border: `1px solid ${UI.rule}`, background: "none", fontFamily: UI.mono, fontSize: "0.65rem", letterSpacing: "0.08em", textTransform: "uppercase", color: UI.inkLight, cursor: "pointer" }}
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
}
