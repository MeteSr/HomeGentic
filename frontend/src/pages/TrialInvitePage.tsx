/**
 * /trial?code=… — the link in a pilot invite (scripts/ops/trial-invites.mjs).
 *
 * 90 days of Pro (homeowners) or ContractorPro (contractors) free, as a
 * Stripe trial on the normal price with no card up front. The page reads the
 * plan and last day out of the code; the voice Worker checks the code's
 * signature, its date, and that it hasn't been used by another account. Signed-out visitors sign in first
 * and are sent back here.
 */
import React, { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { PageHead } from "@/components/PageHead";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { useAuthStore } from "@/store/authStore";
import { useAuth } from "@/contexts/AuthContext";
import { paymentService } from "@/services/payment";
import { PLANS } from "@/services/planConstants";
import { setReturnPath } from "@/utils/returnPath";
import { TRIAL_DAYS, parseTrialInvite, trialInviteExpired } from "@homegentic/shared/trialInvite";

export default function TrialInvitePage() {
  const [params] = useSearchParams();
  const code = params.get("code") ?? "";
  const invite = parseTrialInvite(code);
  const { isAuthenticated } = useAuthStore();
  const { login, devLogin } = useAuth();
  const [starting, setStarting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const UI = {
    page: {
      minHeight: "100vh",
      background: V2_COLORS.lblue,
      display: "flex",
      flexDirection: "column" as const,
      alignItems: "center",
      justifyContent: "center",
      padding: "3rem 1.5rem",
      fontFamily: V2_FONTS.body,
    },
    card: {
      background: V2_COLORS.paper,
      border: `1px solid ${V2_COLORS.border}`,
      maxWidth: 520,
      width: "100%",
      padding: "3rem 2.5rem",
      textAlign: "center" as const,
    },
    h1: {
      fontFamily: V2_FONTS.display,
      fontSize: "clamp(1.75rem, 4vw, 2.25rem)",
      fontWeight: 900,
      color: V2_COLORS.ink,
      letterSpacing: "-0.5px",
      margin: "0 0 0.75rem",
    },
    body: { fontSize: "1rem", color: V2_COLORS.muted, lineHeight: 1.7, margin: "0 0 2rem" },
    cta: {
      display: "inline-block",
      fontFamily: V2_FONTS.body,
      fontWeight: 600,
      fontSize: "0.9375rem",
      color: V2_COLORS.paper,
      background: V2_COLORS.blue,
      textDecoration: "none",
      padding: "0.75rem 2rem",
      border: "none",
      cursor: "pointer",
    },
  };

  const signIn = () => {
    setReturnPath(window.location.pathname + window.location.search);
    (import.meta.env.DEV ? devLogin : login)();
  };

  const start = async () => {
    if (!invite) return;
    setStarting(true);
    setErrorMsg("");
    try {
      await paymentService.startTrialCheckout(invite.tier, code);
    } catch (e: any) {
      setErrorMsg(e?.message || "The free trial couldn't be started. Please try again, or contact support.");
      setStarting(false);
    }
  };

  let content: React.ReactNode;
  if (!invite) {
    content = (
      <>
        <h1 style={UI.h1}>Invite link incomplete</h1>
        <p style={UI.body}>This link is missing its invite code. Open the full link from your invitation.</p>
        <Link to="/support" style={UI.cta}>
          Contact support
        </Link>
      </>
    );
  } else if (trialInviteExpired(invite)) {
    content = (
      <>
        <h1 style={UI.h1}>This invite has expired</h1>
        <p style={UI.body}>Invite links last a few weeks. Ask the person who invited you for a new link.</p>
        <Link to="/support" style={UI.cta}>
          Contact support
        </Link>
      </>
    );
  } else {
    const plan = PLANS.find((p) => p.tier === invite.tier);
    const name = invite.tier.replace("Contractor", "Contractor ");
    const price = plan ? `$${plan.price} a ${plan.period}` : "the normal price";
    content = (
      <>
        <div style={{ marginBottom: "1.5rem" }}>
          <Sparkles size={40} color={V2_COLORS.blue} />
        </div>
        <h1 style={UI.h1}>
          {TRIAL_DAYS} days of {name}, free
        </h1>
        <p style={UI.body}>
          You've been invited to try HomeGentic {name}. No card needed to start. If you'd like to keep {name} after{" "}
          {TRIAL_DAYS} days, add a card before the trial ends and it carries on at {price}. If you don't, your account
          goes back to the Free plan and your records stay.
        </p>
        {errorMsg && (
          <p role="alert" style={{ ...UI.body, color: V2_COLORS.coralText, marginTop: "-1rem" }}>
            {errorMsg}
          </p>
        )}
        {isAuthenticated ? (
          <button onClick={start} disabled={starting} style={UI.cta}>
            {starting ? "Starting…" : "Start my free trial"}
          </button>
        ) : (
          <button onClick={signIn} style={UI.cta}>
            Sign in to start
          </button>
        )}
      </>
    );
  }

  return (
    <>
      <PageHead>
        <title>Your Free Trial — HomeGentic</title>
        {/* Invite links are personal: keep them out of search. */}
        <meta name="robots" content="noindex" />
      </PageHead>
      <div style={UI.page}>
        <div style={UI.card}>{content}</div>
      </div>
    </>
  );
}
