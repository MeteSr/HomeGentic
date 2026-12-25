/**
 * Settings → Subscription, for a running plan nobody is paying for: the
 * pilot's 90-day free trial, an admin's grant, or the free year that comes
 * with a home's record. Says when it ends and what happens then, and for a
 * trial offers Stripe's page for adding a card (the plan then carries on at
 * its normal price).
 */
import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { paymentService, type FreePlan, type TrialStatus } from "@/services/payment";
import { PLANS } from "@/services/planConstants";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";

const shortDate = (ms: number) => new Date(ms).toLocaleDateString();
const longDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });

/** The one-line plan status under the tier badge. */
export function planStatusLine(
  s: { expiresAt: number | null; cancelledAt: number | null; freePlan: FreePlan | null },
  now = Date.now(),
): string {
  if (s.expiresAt && s.expiresAt < now) return "Expired";
  if (s.expiresAt && s.freePlan === "Trial") return `Free trial, ends ${shortDate(s.expiresAt)}`;
  if (s.expiresAt && s.freePlan) return `Free until ${shortDate(s.expiresAt)}, doesn't renew`;
  if (s.cancelledAt && s.expiresAt) return `Cancelled — access ends ${shortDate(s.expiresAt)}`;
  if (s.expiresAt) return `Renews ${shortDate(s.expiresAt)}`;
  return "Active subscription";
}

function priceLabel(tier: string): string {
  const plan = PLANS.find((p) => p.tier === tier);
  return plan ? `$${plan.price} a ${plan.period}` : "its normal price";
}

const tierName = (tier: string) => tier.replace("Contractor", "Contractor ");

export default function FreePlanNotice({
  kind,
  tier,
  expiresAt,
}: {
  kind: FreePlan;
  tier: string;
  expiresAt: number | null;
}) {
  const [trial, setTrial] = useState<TrialStatus | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (kind !== "Trial") return;
    paymentService
      .getTrialStatus()
      .then(setTrial)
      .catch(() => setTrial(null));
  }, [kind]);

  const ends = trial?.trialing ? trial.trialEnd : expiresAt;
  const when = ends ? longDate(ends) : "the end of the trial";
  const name = tierName(tier);

  const addCard = async () => {
    setOpening(true);
    try {
      await paymentService.openTrialCard();
    } catch (err: any) {
      toast.error(err?.message ?? "Couldn't open the card page");
      setOpening(false);
    }
  };

  let text: string;
  let button: string | null = null;
  if (kind === "Trial") {
    if (trial?.trialing && trial.hasCard) {
      text = `Your card is on file, so ${name} carries on at ${priceLabel(tier)} from ${when}. Cancel before then and nothing is charged.`;
      button = "Change card";
    } else if (trial?.trialing) {
      text = `Add a card before ${when} to keep ${name} at ${priceLabel(tier)}. Without one, your account goes back to the Free plan on ${when} and your records stay. Nothing is charged until then.`;
      button = "Add a card";
    } else {
      text = `Your free trial ends ${when}. After that your account goes back to the Free plan unless a card is on file.`;
    }
  } else if (kind === "Handoff") {
    text = `Your free year of ${name} came with your home's record. It ends on ${when} and doesn't renew, so nothing will be charged.`;
  } else {
    text = `This ${name} plan was given to you free. It ends on ${when} and doesn't renew, so nothing will be charged.`;
  }

  return (
    <div
      role="note"
      style={{
        border: `1px solid ${V2_COLORS.border}`,
        background: V2_COLORS.lblue,
        borderRadius: V2_RADIUS.sm,
        padding: "0.875rem 1rem",
        margin: "0 0 0.75rem",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "0.75rem",
      }}
    >
      <p
        style={{
          fontFamily: V2_FONTS.body,
          fontSize: "0.875rem",
          color: V2_COLORS.ink,
          margin: 0,
          flex: "1 1 18rem",
          lineHeight: 1.55,
        }}
      >
        {text}
      </p>
      {button && (
        <button
          onClick={addCard}
          disabled={opening}
          style={{
            fontFamily: V2_FONTS.body,
            fontWeight: 600,
            fontSize: "0.875rem",
            padding: "0.5rem 1.1rem",
            border: "none",
            background: V2_COLORS.blue,
            color: V2_COLORS.paper,
            cursor: "pointer",
            borderRadius: V2_RADIUS.sm,
          }}
        >
          {opening ? "Opening…" : button}
        </button>
      )}
    </div>
  );
}
