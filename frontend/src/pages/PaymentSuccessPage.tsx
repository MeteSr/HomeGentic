import { useEffect, useCallback, useState } from "react";
import { setReturnPath } from "@/utils/returnPath";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { PageHead } from "@/components/PageHead";
import { CheckCircle, Gift } from "lucide-react";
import { V2_COLORS, V2_FONTS } from "@/theme";
import { paymentService } from "@/services/payment";
import { useAuthStore } from "@/store/authStore";
import { useAuth } from "@/contexts/AuthContext";
import { voiceAgentFetch } from "@/services/voiceAgentHeaders";
import { e2eMock } from "@/utils/e2eMock";

type PageState = "verifying" | "awaiting-login" | "subscription" | "gift" | "error";

const VOICE_AGENT_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";

export default function PaymentSuccessPage() {
  const [params]    = useSearchParams();
  const navigate    = useNavigate();
  const { isAuthenticated } = useAuthStore();
  const { login, devLogin } = useAuth();

  // PaymentElement flow sends subscription_id + tier + billing
  const subscriptionId    = params.get("subscription_id") ?? "";
  // Stripe appends this to the return_url on success
  const paymentIntentId   = params.get("payment_intent") ?? "";
  // Legacy Stripe-hosted checkout flow sends session_id
  const sessionId         = params.get("session_id") ?? "";
  // PaymentElement also passes tier/billing directly in the URL
  const urlTier           = params.get("tier") ?? "";

  const [state, setState]       = useState<PageState>("verifying");
  const [giftToken, setGiftToken] = useState<string>("");
  const [errorMsg, setErrorMsg]   = useState<string>("");
  const [tierName, setTierName]   = useState<string>("Pro");
  // Set when the checkout started a free trial: when it ends (ms).
  const [trialEnd, setTrialEnd]   = useState<number | null>(null);

  const verifySubscription = useCallback(async () => {
    // E2E test bypass — avoids a cross-origin fetch that Playwright can't intercept reliably.
    if (e2eMock("verifySubscription")) {
      const mock = e2eMock("verifySubscription");
      if (mock.error) throw new Error(mock.error);
      const t = (mock.tier ?? urlTier).replace("Contractor", "Contractor ");
      if (t) setTierName(t);
      setState("subscription");
      setTimeout(() => navigate("/dashboard"), 2500);
      return;
    }
    // The Worker identifies the caller from x-agent-session and checks they
    // own the subscription; no principal is sent in the body.
    const resp = await voiceAgentFetch(`${VOICE_AGENT_URL}/api/stripe/verify-subscription`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subscriptionId,
        paymentIntentId: paymentIntentId || undefined,
      }),
    });
    const data = await resp.json();
    if (data.error) throw new Error(data.error);
    const t = (data.tier ?? urlTier).replace("Contractor", "Contractor ");
    if (t) setTierName(t);
    setState("subscription");
    setTimeout(() => navigate("/dashboard"), 2500);
  }, [subscriptionId, paymentIntentId, urlTier, navigate]);

  useEffect(() => {
    // New PaymentElement flow: verify subscription
    if (subscriptionId) {
      if (!isAuthenticated) {
        // Payment succeeded but user hasn't set up their account yet.
        // Save this URL so AuthContext can redirect back here after login.
        setReturnPath(window.location.pathname + window.location.search);
        setState("awaiting-login");
        return;
      }
      verifySubscription().catch((e) => {
        setErrorMsg(e?.message ?? "Verification failed.");
        setState("error");
      });
      return;
    }

    // Legacy Stripe-hosted checkout flow
    if (!sessionId) { setState("error"); setErrorMsg("No session ID found."); return; }
    // E2E test bypass — avoids a cross-origin fetch that Playwright can't intercept reliably.
    if (e2eMock("verifySession")) {
      const mock = e2eMock("verifySession");
      if (mock.error) { setErrorMsg(mock.error); setState("error"); return; }
      if (mock.type === "gift") { setGiftToken(mock.giftToken); setState("gift"); return; }
      if (mock.tier) setTierName(mock.tier.replace("Contractor", "Contractor "));
      if (mock.trialEnd) setTrialEnd(mock.trialEnd);
      setState("subscription");
      return;
    }
    paymentService.verifyStripeSession(sessionId).then((result) => {
      if (result.type === "gift") {
        setGiftToken(result.giftToken);
        setState("gift");
      } else {
        if (result.tier) setTierName(result.tier.replace("Contractor", "Contractor "));
        if (result.trialEnd) setTrialEnd(result.trialEnd);
        setState("subscription");
      }
    }).catch((e) => {
      setErrorMsg(e?.message ?? "Verification failed.");
      setState("error");
    });
  }, [subscriptionId, sessionId, isAuthenticated, verifySubscription]);

  const UI = {
    page:   { minHeight: "100vh", background: V2_COLORS.lblue, display: "flex", flexDirection: "column" as const, alignItems: "center", justifyContent: "center", padding: "3rem 1.5rem", fontFamily: V2_FONTS.body },
    card:   { background: V2_COLORS.paper, border: `1px solid ${V2_COLORS.border}`, maxWidth: 520, width: "100%", padding: "3rem 2.5rem", textAlign: "center" as const },
    icon:   { marginBottom: "1.5rem" },
    h1:     { fontFamily: V2_FONTS.display, fontSize: "clamp(1.75rem, 4vw, 2.25rem)", fontWeight: 900, color: V2_COLORS.ink, letterSpacing: "-0.5px", margin: "0 0 0.75rem" },
    body:   { fontSize: "1rem", color: V2_COLORS.muted, lineHeight: 1.7, margin: "0 0 2rem" },
    token:  { fontFamily: V2_FONTS.mono, fontSize: "0.75rem", background: V2_COLORS.lblue, color: V2_COLORS.ink, padding: "0.75rem 1rem", margin: "0 0 2rem", wordBreak: "break-all" as const, textAlign: "left" as const },
    cta:    { display: "inline-block", fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.9375rem", color: V2_COLORS.paper, background: V2_COLORS.blue, textDecoration: "none", padding: "0.75rem 2rem" },
    link:   { display: "block", marginTop: "1rem", fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, textDecoration: "none" },
  };

  if (state === "verifying") {
    return (
      <div style={UI.page}>
        <div style={UI.card}>
          <p style={{ fontFamily: V2_FONTS.body, color: V2_COLORS.muted }}>Confirming your payment…</p>
        </div>
      </div>
    );
  }

  if (state === "awaiting-login") {
    return (
      <>
        <PageHead><title>One Last Step — HomeGentic</title></PageHead>
        <div style={UI.page}>
          <div style={UI.card}>
            <div style={UI.icon}><CheckCircle size={40} color={V2_COLORS.blue} /></div>
            <h1 style={UI.h1}>Payment confirmed</h1>
            <p style={UI.body}>
              Your payment went through. Now set up your secure passkey to activate
              your subscription and access your dashboard.
            </p>
            <button
              onClick={import.meta.env.DEV ? devLogin : login}
              style={{ ...UI.cta, border: "none", cursor: "pointer", width: "100%" }}
            >
              Set up my account →
            </button>
          </div>
        </div>
      </>
    );
  }

  if (state === "error") {
    return (
      <>
        <PageHead><title>Payment Error — HomeGentic</title></PageHead>
        <div style={UI.page}>
          <div style={UI.card}>
            <h1 style={{ ...UI.h1, color: V2_COLORS.coralText }}>Something went wrong</h1>
            <p style={UI.body}>{errorMsg}</p>
            <Link to="/pricing" style={UI.cta}>Back to Pricing</Link>
            <Link to="/support" style={UI.link}>Contact support</Link>
          </div>
        </div>
      </>
    );
  }

  if (state === "gift") {
    return (
      <>
        <PageHead><title>Gift Sent — HomeGentic</title></PageHead>
        <div style={UI.page}>
          <div style={UI.card}>
            <div style={UI.icon}><Gift size={40} color={V2_COLORS.blue} /></div>
            <h1 style={UI.h1}>Gift is on its way</h1>
            <p style={UI.body}>
              Payment confirmed. We've emailed your recipient a link to redeem their year of Pro.
              If it doesn't arrive, send them this redeem link yourself.
            </p>
            <div style={UI.token}>{`${window.location.origin}/gift/redeem?token=${giftToken}`}</div>
            <Link to="/dashboard" style={UI.cta}>Go to Dashboard</Link>
          </div>
        </div>
      </>
    );
  }

  if (trialEnd) {
    const ends = new Date(trialEnd).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
    return (
      <>
        <PageHead><title>Your Free Trial — HomeGentic</title></PageHead>
        <div style={UI.page}>
          <div style={UI.card}>
            <div style={UI.icon}><CheckCircle size={40} color={V2_COLORS.blue} /></div>
            <h1 style={UI.h1}>Your free trial has started</h1>
            <p style={UI.body}>
              You have {tierName} until {ends}, and nothing has been charged. To keep {tierName} after
              that, add a card in Settings before then. Without a card, your account goes back to the
              Free plan and your records stay.
            </p>
            <Link to="/dashboard" style={UI.cta}>Go to Dashboard</Link>
            <Link to="/settings?tab=subscription" style={UI.link}>Add a card in Settings</Link>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead><title>Welcome to {tierName} — HomeGentic</title></PageHead>
      <div style={UI.page}>
        <div style={UI.card}>
          <div style={UI.icon}><CheckCircle size={40} color={V2_COLORS.blue} /></div>
          <h1 style={UI.h1}>Welcome to {tierName}</h1>
          <p style={UI.body}>
            Your subscription is active. Your verified home record is now building toward a higher
            HomeGentic Score and a stronger resale position.
          </p>
          <Link to="/dashboard" style={UI.cta}>Go to Dashboard</Link>
          <p style={{ ...UI.link, fontFamily: V2_FONTS.body, fontSize: "0.6rem", letterSpacing: "0.08em", textTransform: "uppercase" as const, color: V2_COLORS.muted, marginTop: "1rem" }}>
            Redirecting automatically…
          </p>
        </div>
      </div>
    </>
  );
}
