/**
 * Bid to List notices shared by the seller and agent pages: who holds the
 * brokerage licence (and the affiliate disclosure when HomeGentic's broker
 * owns another brokerage that may bid), the "opens soon" state while Bid to
 * List is closed, and the per-listing notice that an affiliated brokerage bid.
 */

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { brokerageService, type BidToListInfo } from "@/services/brokerage";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";

const UI = V2_COLORS;

const noteStyle: React.CSSProperties = {
  fontFamily: V2_FONTS.body,
  fontSize: "0.8125rem",
  color: UI.muted,
  lineHeight: 1.55,
  margin: 0,
};

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Bid to List's info (open switch, licence, affiliates); null until loaded or if it can't load. */
export function useBidToListInfo(): BidToListInfo | null {
  const [info, setInfo] = useState<BidToListInfo | null>(null);
  useEffect(() => {
    let live = true;
    brokerageService
      .getBidToListInfo()
      .then((i) => live && setInfo(i))
      .catch((e) => console.error("[BidToList] info failed:", e));
    return () => {
      live = false;
    };
  }, []);
  return info;
}

/** The licensed-brokerage line and, when there is one, the affiliate disclosure. */
export function BidToListDisclosure({ info }: { info: BidToListInfo }) {
  if (!info.brokerageLicense) return null;
  const names = joinNames(info.affiliatedBrokerages.map((a) => a.name));
  const many = info.affiliatedBrokerages.length > 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <p style={noteStyle}>
        {info.brokerageName} is a licensed Florida real estate broker (licence {info.brokerageLicense}).
        {names
          ? ` Its broker, ${info.brokerOfRecord}, also owns ${names}, which may bid on listings here.`
          : ` Its broker is ${info.brokerOfRecord}.`}
      </p>
      {names && (
        <p style={noteStyle}>
          {many
            ? "Each bids on the same terms as every other agent and pays the same referral fee if it wins."
            : "It bids on the same terms as every other agent and pays the same referral fee if it wins."}{" "}
          Bids are sealed: no agent sees another's bid, the seller sees terms only once three bids are in or bidding
          closes, and no one at HomeGentic or {names} can see a bid before the seller does.
        </p>
      )}
    </div>
  );
}

/** Shown in place of Bid to List while it is closed. */
export function BidToListClosed({ audience }: { audience: "seller" | "agent" }) {
  return (
    <div
      style={{
        background: UI.paper,
        border: `1px solid ${UI.cardBorder}`,
        borderRadius: V2_RADIUS.card,
        padding: "28px 26px",
        maxWidth: 640,
        margin: "2rem auto",
      }}
    >
      <h1 style={{ fontFamily: V2_FONTS.display, fontWeight: 800, fontSize: "1.4rem", color: UI.ink, margin: 0 }}>
        Bid to List opens soon
      </h1>
      <p style={{ ...noteStyle, fontSize: "0.95rem", color: UI.muted2, marginTop: 10 }}>
        HomeGentic is finishing its Florida brokerage licence. Agents' referral fees can only be paid to a licensed
        brokerage, so Bid to List opens once that's done.
      </p>
      {audience === "seller" ? (
        <p style={{ ...noteStyle, fontSize: "0.95rem", color: UI.muted2, marginTop: 10 }}>
          Your home record is ready when it opens. Keep adding to it: agents see what you've documented.
        </p>
      ) : (
        <p style={{ ...noteStyle, fontSize: "0.95rem", color: UI.muted2, marginTop: 10 }}>
          There are no listings to bid on yet. Meanwhile,{" "}
          <Link to="/brokerage" style={{ color: UI.blue, fontWeight: 600 }}>
            set up your brokerage
          </Link>{" "}
          so you're ready: your broker signs it up and approves you.
        </p>
      )}
    </div>
  );
}

/** On a listing, when a brokerage affiliated with HomeGentic's broker has bid. Never says which bid. */
export function AffiliateBidNotice({ requestId }: { requestId: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let live = true;
    brokerageService
      .affiliateHasBid(requestId)
      .then((yes) => live && setShown(yes))
      .catch(() => live && setShown(false));
    return () => {
      live = false;
    };
  }, [requestId]);
  if (!shown) return null;
  return (
    <div
      role="note"
      style={{
        background: UI.amberBg,
        border: `1px solid ${UI.amberBorder}`,
        borderRadius: V2_RADIUS.card - 4,
        padding: "12px 14px",
        fontFamily: V2_FONTS.body,
        fontSize: "0.85rem",
        color: UI.amberText,
      }}
    >
      A brokerage affiliated with HomeGentic's broker has bid on this listing. Its bid is sealed and treated like every
      other, and which bid is theirs isn't shown.
    </div>
  );
}
