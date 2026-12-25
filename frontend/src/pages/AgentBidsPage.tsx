/**
 * AgentBidsPage — Bid to List A4 · /agents/bids
 * Status board. Agents are never told what another agent bid, how many bids a
 * listing has, or why they lost — publishing that would turn every future
 * auction into a race to undercut.
 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { listingService, type ListingProposal } from "@/services/listing";
import { feeService } from "@/services/fee";
import { brokerageService } from "@/services/brokerage";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";
import { formatCents } from "@/utils/format";

const UI = V2_COLORS;

const STATUS_STYLE: Record<string, { label: string; bg: string; color: string }> = {
  Accepted:  { label: "WON",          bg: UI.greenBg,      color: UI.green },
  Chosen:    { label: "CHOSEN",       bg: UI.blueTintSurface, color: UI.blue },
  Pending:   { label: "SEALED",       bg: UI.neutralSurface, color: UI.muted },
  Rejected:  { label: "NOT SELECTED", bg: UI.neutralSurface, color: UI.muted2 },
  Withdrawn: { label: "WITHDRAWN",    bg: UI.neutralSurface, color: UI.muted2 },
};

export default function AgentBidsPage() {
  const [proposals, setProposals] = useState<ListingProposal[]>([]);
  const [loading, setLoading] = useState(true);
  /** Bids the seller chose whose platform fee is still to pay. */
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  /** The agent's brokerage pays the referral fee (their broker approved them). */
  const [brokeragePays, setBrokeragePays] = useState(false);

  useEffect(() => {
    listingService.getMyProposals().then((p) => { setProposals(p); setLoading(false); }).catch(() => setLoading(false));
    feeService.getMyFees()
      .then((fees) => setChosen(new Set(fees.filter((f) => f.status === "Owed" || f.status === "Invoiced").map((f) => f.proposalId))))
      .catch(() => {});
    brokerageService.getMyMembership().then((m) => setBrokeragePays(!!m?.approved)).catch(() => {});
  }, []);

  const won = proposals.filter((p) => p.status === "Accepted");

  return (
    <Layout>
      <div style={{ maxWidth: 1180, margin: "0 auto", padding: "2rem 1.5rem 4rem" }}>
        <h1 style={{ fontFamily: V2_FONTS.display, fontWeight: 800, fontSize: "clamp(22px,2.4vw,28px)", color: UI.ink, margin: "0 0 6px" }}>My bids</h1>
        <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.9rem", color: UI.muted, margin: "0 0 20px" }}>
          {proposals.length} bids placed, {won.length} won this quarter
        </p>

        {loading ? (
          <div style={{ padding: "3rem", textAlign: "center", color: UI.muted }}>Loading…</div>
        ) : proposals.length === 0 ? (
          <div style={{ padding: "3rem", textAlign: "center", color: UI.muted, fontFamily: V2_FONTS.body }}>No bids yet.</div>
        ) : (
          <div style={{ border: `1px solid ${UI.border}`, borderRadius: V2_RADIUS.card, overflow: "hidden" }}>
            <div style={{
              display: "grid", gridTemplateColumns: "minmax(0,1.5fr) 92px 116px 118px auto", gap: 12, padding: "12px 18px",
              background: UI.neutralSurface, fontFamily: V2_FONTS.mono, fontSize: "0.62rem", fontWeight: 700,
              letterSpacing: "0.1em", color: UI.muted, textTransform: "uppercase",
            }}>
              <span>Listing</span><span>Commission</span><span>Suggested list</span><span>Status</span><span />
            </div>
            {proposals.map((p) => {
              const isChosen = p.status === "Pending" && chosen.has(p.id);
              const s = isChosen ? STATUS_STYLE.Chosen : STATUS_STYLE[p.status] ?? STATUS_STYLE.Pending;
              const action = isChosen ? (brokeragePays ? "Fee due" : "Pay fee") : p.status === "Accepted" ? "View" : null;
              return (
                <div key={p.id} style={{
                  display: "grid", gridTemplateColumns: "minmax(0,1.5fr) 92px 116px 118px auto", gap: 12, padding: 16,
                  borderTop: `1px solid ${UI.border}`, background: p.status === "Accepted" ? "#F7FDF9" : UI.paper, alignItems: "center",
                }}>
                  <span style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: UI.ink }}>Bid {p.letter}</span>
                  <span style={{ fontFamily: V2_FONTS.display, fontWeight: 700, fontSize: "0.9rem" }}>{(p.commissionBps / 100).toFixed(2).replace(/0$/, "")}%</span>
                  <span style={{ fontFamily: V2_FONTS.mono, fontSize: "0.85rem" }}>{formatCents(p.suggestedListCents)}</span>
                  <span style={{
                    fontFamily: V2_FONTS.mono, fontSize: "0.62rem", letterSpacing: "0.06em", padding: "4px 10px",
                    borderRadius: 100, background: s.bg, color: s.color, width: "fit-content",
                  }}>{s.label}</span>
                  {action ? (
                    <Link to={`/agents/bids/${p.id}`} style={{ fontFamily: V2_FONTS.body, fontSize: "0.85rem", fontWeight: 600, color: UI.blue }}>{action}</Link>
                  ) : <span />}
                </div>
              );
            })}
          </div>
        )}

        <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.8rem", color: UI.muted, marginTop: 20, maxWidth: 560 }}>
          You are never told what another agent bid, how many bids a listing has, or why you lost. Publishing that
          would turn every future auction into a race to undercut.
        </p>
      </div>
    </Layout>
  );
}
