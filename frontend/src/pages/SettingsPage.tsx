import React, { useState, useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { MobileAccountPage } from "@/pages/MobileAccountPage";
import { User, CreditCard, Bell, Lock, CheckCircle, Download, Sparkles, Bot } from "lucide-react";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/Button";
import { Badge } from "@/components/Badge";
import { authService } from "@/services/auth";
import { PLANS, type PlanTier } from "@/services/planConstants";
import { paymentService } from "@/services/payment";
import { DeleteAccountSection } from "@/components/DeleteAccountSection";
import { CostSharingSettings } from "@/components/CostSharingSettings";
import { ToggleRow } from "@/components/ToggleRow";
import { winBackService } from "@/services/winBackService";
import { contractorService, DEFAULT_PROFILE_PRIVACY, type ProfilePrivacy } from "@/services/contractor";
import { reportService } from "@/services/report";
import { getPushStatus, enablePush, disablePush, type PushStatus } from "@/services/pushNotifications";
import {
  notificationsConfigured, getNotificationPrefs, setNotificationPrefs, startSmsVerification, confirmSms,
  removeSmsPhone, toE164,
  type NotificationPrefs, type PrefsChanges, type PrefsState, type PushPrefKind, type EmailPrefKey,
} from "@/services/notificationPrefs";
import { useAuthStore } from "@/store/authStore";
import toast from "react-hot-toast";
import UpgradeModal from "@/components/UpgradeModal";
import ContractorBillingPanel from "@/components/ContractorBillingPanel";
import FreePlanNotice, { planStatusLine } from "@/components/FreePlanNotice";
import type { FreePlan } from "@/services/payment";
import { PayoutSetupBox } from "@/components/JobPaymentPanels";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";
import { useBreakpoint } from "@/hooks/useBreakpoint";
import { isValidEmail, isValidPhone } from "@/utils/validators";
import { errorMessage } from "@/services/candid";
import { connectorsLive } from "@/services/aiConnectors";
import { AiAssistantsSettings } from "@/components/AiAssistantsSettings";
import { AgentOffersSetting, ContractorAgentsSettings } from "@/components/ContractorAgents";

type Tab = "account" | "subscription" | "notifications" | "privacy" | "assistants" | "agents";

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: "account",       label: "Account",       icon: <User size={14} /> },
  { key: "subscription",  label: "Subscription",  icon: <CreditCard size={14} /> },
  { key: "notifications", label: "Notifications", icon: <Bell size={14} /> },
  { key: "privacy",       label: "Privacy",       icon: <Lock size={14} /> },
  { key: "assistants",    label: "AI assistants", icon: <Sparkles size={14} /> },
  { key: "agents",        label: "AI agents",     icon: <Bot size={14} /> },
];

/**
 * The tabs this build shows: "AI assistants" waits for the connector flag
 * (docs/AI_CONNECTORS.md); "AI agents" (agents acting for a business,
 * docs/CONTRACTOR_AGENTS.md) is for contractors only.
 */
const visibleTabs = (role?: string) =>
  TABS.filter((t) => (t.key !== "assistants" || connectorsLive()) && (t.key !== "agents" || role === "Contractor"));

// ── Shared section primitives ─────────────────────────────────────────────────

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 style={{ fontFamily: V2_FONTS.body, fontWeight: 700, fontSize: "1rem", color: V2_COLORS.ink, margin: "0 0 1rem" }}>
      {children}
    </h3>
  );
}

function SectionDivider() {
  return <div style={{ borderTop: `1px solid ${V2_COLORS.border}`, margin: "1.75rem 0" }} />;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label style={{ display: "block", fontFamily: V2_FONTS.body, fontWeight: 500, fontSize: "0.875rem", color: V2_COLORS.ink, marginBottom: "0.375rem" }}>
      {children}
    </label>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const [searchParams] = useSearchParams();
  const initialTab = (searchParams.get("tab") as Tab | null) ?? "account";
  const { profile, setProfile } = useAuthStore();
  const tabs = visibleTabs(profile?.role);
  const [tab, setTab] = useState<Tab>(tabs.some((t) => t.key === initialTab) ? initialTab : "account");
  const { isMobile } = useBreakpoint();

  if (isMobile) {
    return (
      <Layout>
        <MobileAccountPage />
      </Layout>
    );
  }

  return (
    <Layout>
      <div style={{ maxWidth: "56rem", margin: "0 auto", padding: "2.5rem 1.5rem" }}>

        <h1 style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "2rem", color: V2_COLORS.ink, marginBottom: "2rem" }}>
          Settings
        </h1>

        <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", gap: "2.5rem" }}>

          {/* Sidebar */}
          <nav style={{ width: isMobile ? "100%" : "11rem", flexShrink: 0 }}>
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                style={{
                  display: "flex", alignItems: "center", gap: "0.625rem",
                  width: "100%", padding: "0.5rem 0.75rem",
                  fontFamily: V2_FONTS.body, fontSize: "0.9375rem",
                  fontWeight: tab === t.key ? 600 : 400,
                  color: tab === t.key ? V2_COLORS.ink : V2_COLORS.muted,
                  background: tab === t.key ? V2_COLORS.lblue : "transparent",
                  border: "none",
                  borderRadius: V2_RADIUS.sm,
                  cursor: "pointer", textAlign: "left",
                  marginBottom: "0.125rem",
                }}
              >
                {t.label}
              </button>
            ))}
          </nav>

          {/* Content */}
          <div style={{ flex: 1, minWidth: 0 }}>
            {tab === "account"       && <AccountTab profile={profile} setProfile={setProfile} />}
            {tab === "subscription"  && <SubscriptionTab profile={profile} />}
            {tab === "notifications" && (profile?.role === "Contractor" ? <ContractorNotificationsTab /> : <NotificationsTab />)}
            {tab === "privacy"       && (profile?.role === "Contractor" ? <ContractorPrivacyTab />      : <PrivacyTab />)}
            {tab === "assistants"    && <AiAssistantsSettings />}
            {tab === "agents"        && profile?.role === "Contractor" && <ContractorAgentsSettings />}
          </div>
        </div>
      </div>
    </Layout>
  );
}

// ── Account tab ───────────────────────────────────────────────────────────────

function AccountTab({ profile, setProfile }: { profile: any; setProfile: any }) {
  const [email,   setEmail]   = useState(profile?.email ?? "");
  const [phone,   setPhone]   = useState(profile?.phone ?? "");
  const [loading, setLoading] = useState(false);

  const handleSave = async () => {
    if (email && !isValidEmail(email)) { toast.error("Enter a valid email address"); return; }
    if (phone && !isValidPhone(phone)) { toast.error("Enter a valid phone number"); return; }
    setLoading(true);
    try {
      const updated = await authService.updateProfile({ email, phone });
      setProfile(updated);
      toast.success("Profile updated!");
    } catch (err: any) {
      toast.error(errorMessage(err, "Update failed"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div>
      <SectionHeading>Account Details</SectionHeading>

      <div style={{ display: "flex", flexDirection: "column", gap: "1rem", marginBottom: "1.5rem" }}>
        <div>
          <FieldLabel>Role</FieldLabel>
          <div style={{ paddingTop: "0.125rem" }}>
            <Badge variant="info">{profile?.role ?? "Unknown"}</Badge>
          </div>
        </div>
        <div>
          <FieldLabel>Email Address</FieldLabel>
          <input className="form-input" type="email" placeholder="you@example.com" value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={email && !isValidEmail(email) ? { borderColor: V2_COLORS.coral } : undefined}
          />
          {email && !isValidEmail(email) && (
            <p style={{ color: V2_COLORS.coralText, fontSize: "0.75rem", marginTop: "0.25rem", fontFamily: V2_FONTS.body }}>Enter a valid email address</p>
          )}
        </div>
        <div>
          <FieldLabel>Phone Number</FieldLabel>
          <input className="form-input" type="tel" placeholder="+1 (555) 000-0000" value={phone}
            onChange={(e) => setPhone(e.target.value)}
            style={phone && !isValidPhone(phone) ? { borderColor: V2_COLORS.coral } : undefined}
          />
          {phone && !isValidPhone(phone) && (
            <p style={{ color: V2_COLORS.coralText, fontSize: "0.75rem", marginTop: "0.25rem", fontFamily: V2_FONTS.body }}>Enter a valid phone number</p>
          )}
        </div>
        <div>
          <Button loading={loading} onClick={handleSave} icon={<CheckCircle size={14} />}>Save Changes</Button>
        </div>
      </div>

    </div>
  );
}

// ── Subscription tab ──────────────────────────────────────────────────────────

function SubscriptionTab({ profile }: { profile: any }) {
  const { tier: cachedTier, setTier: setStoreTier } = useAuthStore();
  const [tier,             setTier]             = useState<PlanTier>(cachedTier ?? (profile?.role === "Contractor" ? "ContractorPro" : "Free"));
  const [expiresAt,        setExpiresAt]        = useState<number | null>(null);
  const [cancelledAt,      setCancelledAt]      = useState<number | null>(null);
  // A free trial, admin grant or handoff year: nothing renews or is charged yet.
  const [freePlan,         setFreePlan]         = useState<FreePlan | null>(null);
  const [subLoaded,        setSubLoaded]        = useState(cachedTier !== null);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);
  const [cancelStep,       setCancelStep]       = useState<"idle" | "confirm" | "loading" | "done">("idle");

  useEffect(() => {
    paymentService.getMySubscription().then((sub) => {
      setTier(sub.tier);
      setStoreTier(sub.tier);
      setExpiresAt(sub.expiresAt);
      if (sub.cancelledAt) {
        setCancelledAt(sub.cancelledAt);
        setCancelStep("done");
      }
    }).catch((e) => console.error("[SettingsPage] subscription load failed:", e)).finally(() => setSubLoaded(true));
    Promise.resolve().then(() => paymentService.getMyFreePlan()).then(setFreePlan)
      .catch((e) => console.error("[SettingsPage] free plan load failed:", e));
  }, []);
  const freeRunning = freePlan !== null && !!expiresAt && expiresAt > Date.now();

  const currentPlan = PLANS.find((p) => p.tier === tier) ?? PLANS[0];
  const isPaid      = tier !== "Free" && tier !== "ContractorFree";

  const handleCancel = async () => {
    setCancelStep("loading");
    try {
      const { expiresAt: accessEndsAt } = await paymentService.cancel();
      paymentService.recordCancellation();
      winBackService.schedule(Date.now());
      setCancelledAt(accessEndsAt);
      setCancelStep("done");
    } catch (err: any) {
      toast.error(errorMessage(err, "Cancellation failed"));
      setCancelStep("confirm");
    }
  };

  if (!subLoaded) {
    return <div style={{ display: "flex", justifyContent: "center", padding: "3rem" }}><div className="spinner-lg" /></div>;
  }

  return (
    <div>
      <SectionHeading>Current Plan</SectionHeading>

      {profile?.role === "Contractor" ? (
        <>
          {freeRunning && <FreePlanNotice kind={freePlan!} tier={tier} expiresAt={expiresAt} />}
          <ContractorBillingPanel
            tier={tier === "ContractorPro" ? "ContractorPro" : "ContractorFree"}
            renewDate={expiresAt && !freeRunning ? new Date(expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null}
            onUpgradeClick={() => setShowUpgradeModal(true)}
            onCancelClick={() => setCancelStep("confirm")}
          />
          <PayoutSetupBox />
        </>
      ) : !isPaid ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap", marginBottom: "1rem" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
              <span style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "1.5rem", color: V2_COLORS.ink }}>Free</span>
              <Badge variant="default" size="sm">Active</Badge>
            </div>
            <button
              onClick={() => setShowUpgradeModal(true)}
              style={{ fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.875rem", padding: "0.55rem 1.25rem", border: "none", background: V2_COLORS.blue, color: V2_COLORS.paper, cursor: "pointer", borderRadius: V2_RADIUS.sm }}
            >
              {profile?.role === "Contractor" ? "Upgrade to ContractorPro →" : "Upgrade to Pro →"}
            </button>
          </div>
          <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, marginBottom: "0.75rem" }}>
            Upgrade to unlock:
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.375rem 1.5rem" }}>
            {(profile?.role === "Contractor"
              ? ["Instant lead alerts", "50 photos per job", "Featured portfolio", "Automatic review requests", "Earnings view", "No referral fees"]
              : ["Score Breakdown", "Insurance Defense Mode", "Resale Ready"]
            ).map((f) => (
              <span key={f} style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.muted, display: "flex", alignItems: "center", gap: "0.35rem" }}>
                <Lock size={10} /> {f}
              </span>
            ))}
          </div>
        </div>
      ) : (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.75rem" }}>
            <Badge variant="info" size="lg">{tier}</Badge>
            <span style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: expiresAt && expiresAt < Date.now() ? V2_COLORS.coral : cancelledAt ? V2_COLORS.coral : V2_COLORS.muted }}>
              {planStatusLine({ expiresAt, cancelledAt, freePlan })}
            </span>
          </div>
          {freeRunning && <FreePlanNotice kind={freePlan!} tier={tier} expiresAt={expiresAt} />}
          {expiresAt && expiresAt < Date.now() && (
            <button
              onClick={() => setShowUpgradeModal(true)}
              aria-label={`Renew ${tier}`}
              style={{ background: V2_COLORS.coral, color: V2_COLORS.paper, border: "none", padding: "0.45rem 1rem", fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.875rem", cursor: "pointer", borderRadius: V2_RADIUS.sm, marginBottom: "0.75rem" }}
            >
              Renew →
            </button>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.375rem" }}>
            {currentPlan.features.map((f) => (
              <span key={f} style={{ fontFamily: V2_FONTS.body, fontSize: "0.75rem", color: V2_COLORS.muted, background: V2_COLORS.lblue, padding: "0.2rem 0.625rem", borderRadius: V2_RADIUS.sm }}>
                {f}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Upgrade options — Contractor upgrade/cancel CTAs live inside ContractorBillingPanel above */}
      {profile?.role !== "Contractor" && PLANS.filter((p) => {
        if (p.tier === "Free" || p.tier === tier) return false;
        return p.tier !== "ContractorPro" && p.tier !== "ContractorFree";
      }).length > 0 && (
        <>
          <SectionDivider />
          <SectionHeading>Upgrade Plan</SectionHeading>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.875rem" }}>
            {PLANS.filter((p) => {
              if (p.tier === "Free" || p.tier === tier) return false;
              return p.tier !== "ContractorPro" && p.tier !== "ContractorFree";
            }).map((plan) => (
              <div key={plan.tier} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "1rem", padding: "1rem", background: plan.tier === "Pro" ? V2_COLORS.lblue : V2_COLORS.paper, borderRadius: V2_RADIUS.sm }}>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "0.2rem" }}>
                    <span style={{ fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.9375rem", color: V2_COLORS.ink }}>{plan.tier}</span>
                    {plan.tier === "Pro" && <Badge variant="info" size="sm">Most Popular</Badge>}
                  </div>
                  <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.muted, fontWeight: 300 }}>{plan.features[0]}, {plan.features[1]}</p>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <p style={{ fontFamily: V2_FONTS.display, fontWeight: 900, fontSize: "1.25rem", lineHeight: 1, marginBottom: "0.5rem", color: V2_COLORS.ink }}>
                    ${plan.price}<span style={{ fontFamily: V2_FONTS.body, fontSize: "0.8rem", fontWeight: 400, color: V2_COLORS.muted }}>/{plan.period}</span>
                  </p>
                  <Button size="sm" variant={plan.tier === "Pro" ? "primary" : "outline"} onClick={() => setShowUpgradeModal(true)}>
                    Upgrade
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Cancellation */}
      {isPaid && cancelStep !== "done" && (
        <>
          <SectionDivider />
          <SectionHeading>Cancel Subscription</SectionHeading>

          {cancelStep === "idle" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div>
                <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, fontWeight: 300, lineHeight: 1.6, marginBottom: "0.75rem" }}>
                  Your plan stops renewing and you won't be charged again. You keep full access until the end of your current billing period{expiresAt ? ` (${new Date(expiresAt).toLocaleDateString()})` : ""}, then your account moves to the Free plan.
                </p>
                <button
                  onClick={() => setCancelStep("confirm")}
                  style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", fontWeight: 600, padding: "0.5rem 1.25rem", border: `1px solid ${V2_COLORS.coral}`, background: "none", color: V2_COLORS.coralText, cursor: "pointer", borderRadius: V2_RADIUS.sm }}
                >
                  Cancel Plan
                </button>
              </div>
            </div>
          )}

          {cancelStep === "confirm" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div style={{ padding: "1rem", background: "#FEF2EF", borderRadius: V2_RADIUS.sm }}>
                <p style={{ fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.875rem", color: V2_COLORS.coralText, marginBottom: "0.5rem" }}>
                  You will lose access to:
                </p>
                <ul style={{ listStyle: "none", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                  {currentPlan.features.filter((f) => !PLANS[0].features.includes(f)).map((f) => (
                    <li key={f} style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.muted }}>
                      — {f}
                    </li>
                  ))}
                </ul>
              </div>
              <div style={{ padding: "0.875rem 1rem", background: V2_COLORS.lblue, borderRadius: V2_RADIUS.sm }}>
                <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.blue, lineHeight: 1.6 }}>
                  <strong>Your records stay in your account.</strong> Everything you've logged is still there on the Free plan, and you can export it from Settings at any time.
                </p>
              </div>
              <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted }}>
                Your access continues until{expiresAt ? ` ${new Date(expiresAt).toLocaleDateString()}` : " the end of your billing period"}, then your account moves to the Free plan. You won't be charged again.
              </p>
              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap" }}>
                <button
                  onClick={handleCancel}
                  style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", fontWeight: 600, padding: "0.5rem 1.25rem", border: "none", background: V2_COLORS.coral, color: V2_COLORS.paper, cursor: "pointer", borderRadius: V2_RADIUS.sm }}
                >
                  Confirm Cancellation
                </button>
                <button
                  onClick={() => setCancelStep("idle")}
                  style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", padding: "0.5rem 1.25rem", border: `1px solid ${V2_COLORS.border}`, background: "none", color: V2_COLORS.muted, cursor: "pointer", borderRadius: V2_RADIUS.sm }}
                >
                  Keep Plan
                </button>
              </div>
            </div>
          )}

          {cancelStep === "loading" && (
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
              <div className="spinner-lg" style={{ width: "1rem", height: "1rem" }} />
              <span style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted }}>Processing cancellation…</span>
            </div>
          )}
        </>
      )}

      {/* Post-cancellation */}
      {cancelStep === "done" && (
        <>
          <SectionDivider />
          <div style={{ display: "flex", alignItems: "flex-start", gap: "0.75rem", marginBottom: "1rem" }}>
            <CheckCircle size={16} color={V2_COLORS.blue} style={{ flexShrink: 0, marginTop: "0.125rem" }} />
            <div>
              <p style={{ fontFamily: V2_FONTS.body, fontWeight: 600, fontSize: "0.9375rem", color: V2_COLORS.blue, marginBottom: "0.25rem" }}>
                Subscription cancelled
              </p>
              <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted }}>
                {(cancelledAt ?? expiresAt) && expiresAt
                  ? `You have full access until ${new Date(expiresAt).toLocaleDateString()}. After that, your account will be closed.`
                  : "Your cancellation has been recorded. All your ICP records remain intact."}
              </p>
            </div>
          </div>
        </>
      )}

      <UpgradeModal open={showUpgradeModal} onClose={() => setShowUpgradeModal(false)} />
    </div>
  );
}

// ── Notifications tabs ────────────────────────────────────────────────────────

/**
 * Push notifications in this browser. Hidden when the browser has no Push API
 * or no notification relay is configured.
 */
function BrowserPushRow() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy,   setBusy]   = useState(false);

  useEffect(() => {
    let live = true;
    getPushStatus().then((s) => { if (live) setStatus(s); }).catch(() => { if (live) setStatus("unavailable"); });
    return () => { live = false; };
  }, []);

  if (status === null || status === "unavailable") return null;

  async function toggle(next: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const s = next ? await enablePush() : await disablePush();
      setStatus(s);
      if (s === "on") toast.success("Notifications are on for this browser");
      else if (s === "denied") toast.error("Notifications are blocked in your browser settings");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change notifications");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ToggleRow
      label="Push Notifications in This Browser"
      desc={status === "denied"
        ? "Blocked in your browser settings — allow notifications for this site to turn them on"
        : "Alerts for jobs to sign and quote activity, even when HomeGentic isn't open"}
      value={status === "on"}
      onChange={toggle}
    />
  );
}

/** Deep-merge a change into preferences, for showing it before the relay confirms. */
function withChanges(p: NotificationPrefs, c: PrefsChanges): NotificationPrefs {
  return {
    push:  { ...p.push,  ...c.push },
    email: { ...p.email, ...c.email },
    sms:   c.sms ? { ...p.sms, ...c.sms } : p.sms,
  };
}

/**
 * The signed-in user's preferences from the notification relay. `state` stays
 * null — and the rows it backs stay hidden — when no relay is configured or it
 * can't be reached. `change` shows a change at once, saves it, and rolls it
 * back if the save fails.
 */
function useRelayPrefs() {
  const [state, setState] = useState<PrefsState | null>(null);

  useEffect(() => {
    if (!notificationsConfigured()) return;
    let live = true;
    getNotificationPrefs().then((s) => { if (live) setState(s); }).catch(() => {});
    return () => { live = false; };
  }, []);

  async function change(changes: PrefsChanges) {
    if (!state) return;
    const before = state;
    setState({ ...before, prefs: withChanges(before.prefs, changes) });
    try {
      setState(await setNotificationPrefs(changes));
    } catch (err) {
      setState(before);
      toast.error(err instanceof Error ? err.message : "Couldn't save notification settings");
    }
  }

  return { state, setState, change };
}

type RelayPrefs = ReturnType<typeof useRelayPrefs>;

/** Email rows backed by the relay; none when email isn't configured. */
function emailRows(relay: RelayPrefs, rows: { key: EmailPrefKey; label: string; desc: string }[]) {
  const { state, change } = relay;
  if (!state?.channels.email) return [];
  return rows.map(({ key, label, desc }) => ({
    label, desc,
    value:    state.prefs.email[key],
    onChange: (v: boolean) => change({ email: { [key]: v } }),
  }));
}

const smallLink: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer",
  fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.blue, textDecoration: "underline",
};

/**
 * "SMS Alerts". Texts only go to a number the user has confirmed: turning the
 * switch on without one opens an inline form that texts a code and checks it.
 * Hidden when the relay can't send texts.
 */
function SmsAlertsRow({ relay, desc, last }: { relay: RelayPrefs; desc: string; last?: boolean }) {
  const { state, setState, change } = relay;
  const [setup,  setSetup]  = useState(false);
  const [stage,  setStage]  = useState<"phone" | "code">("phone");
  const [input,  setInput]  = useState("");
  const [phone,  setPhone]  = useState("");
  const [code,   setCode]   = useState("");
  const [busy,   setBusy]   = useState(false);
  const [error,  setError]  = useState<string | null>(null);

  if (!state?.channels.sms) return null;
  const { sms } = state.prefs;

  function closeSetup() {
    setSetup(false); setStage("phone"); setCode(""); setError(null);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, "Something went wrong"));
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () => run(async () => {
    const e164 = toE164(input);
    if (!e164) throw new Error("Enter a mobile number, with the country code if it's outside the US");
    await startSmsVerification(e164);
    setPhone(e164);
    setStage("code");
  });

  const confirm = () => run(async () => {
    setState(await confirmSms(phone, code.trim()));
    closeSetup();
    toast.success("Text alerts are on");
  });

  const remove = () => run(async () => {
    setState(await removeSmsPhone());
    toast.success("Number removed");
  });

  const onToggle = (next: boolean) => {
    if (sms.phone) change({ sms: { enabled: next } });
    else if (next) setSetup(true);
    else closeSetup();
  };

  const inputLabel: React.CSSProperties = {
    display: "block", fontFamily: V2_FONTS.body, fontWeight: 500, fontSize: "0.875rem", color: V2_COLORS.ink, marginBottom: "0.375rem",
  };

  return (
    <ToggleRow
      label="SMS Alerts"
      desc={sms.phone ? `${desc} Texts go to ${sms.phone}.` : desc}
      value={sms.phone ? sms.enabled : setup}
      onChange={onToggle}
      last={last}
    >
      {sms.phone && (
        <div style={{ marginTop: "0.5rem" }}>
          <button type="button" style={smallLink} onClick={remove} disabled={busy}>Remove this number</button>
        </div>
      )}
      {!sms.phone && setup && (
        <div style={{ marginTop: "0.875rem", maxWidth: "22rem" }}>
          {stage === "phone" ? (
            <>
              <label htmlFor="sms-phone" style={inputLabel}>Mobile number</label>
              <input id="sms-phone" className="form-input" type="tel" autoComplete="tel" placeholder="+1 (512) 555-0142"
                value={input} onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !busy) sendCode(); }} />
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginTop: "0.75rem" }}>
                <Button size="sm" onClick={sendCode} disabled={busy || !input.trim()}>Text me a code</Button>
                <button type="button" style={smallLink} onClick={closeSetup}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              <label htmlFor="sms-code" style={inputLabel}>Code we texted to {phone}</label>
              <input id="sms-code" className="form-input" inputMode="numeric" autoComplete="one-time-code"
                value={code} onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !busy) confirm(); }} />
              <div style={{ display: "flex", gap: "0.75rem", alignItems: "center", marginTop: "0.75rem" }}>
                <Button size="sm" onClick={confirm} disabled={busy || !code.trim()}>Confirm</Button>
                <button type="button" style={smallLink} onClick={() => { setStage("phone"); setCode(""); setError(null); }}>
                  Use a different number
                </button>
              </div>
            </>
          )}
          {error && (
            <p role="alert" style={{ color: V2_COLORS.coralText, fontSize: "0.8125rem", marginTop: "0.5rem", fontFamily: V2_FONTS.body }}>{error}</p>
          )}
          <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.75rem", color: V2_COLORS.muted, marginTop: "0.75rem" }}>
            Message and data rates may apply. Reply STOP to any alert to opt out.
          </p>
        </div>
      )}
    </ToggleRow>
  );
}

function ContractorNotificationsTab() {
  const [newLead,     setNewLead]     = useState(false);
  const [leadLoaded,  setLeadLoaded]  = useState(false);
  const relay = useRelayPrefs();
  const push = relay.state?.prefs.push;

  useEffect(() => {
    let live = true;
    contractorService.getMyProfile()
      .then((p) => { if (live) { setNewLead(p?.notifyPush ?? false); setLeadLoaded(true); } })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  // Saved straight to the contractor profile — it decides who the relay
  // sends new-lead pushes to, on every device.
  async function toggleNewLead(next: boolean) {
    if (!leadLoaded) return;
    setNewLead(next);
    try {
      await contractorService.setLeadPushAlerts(next);
    } catch (err) {
      setNewLead(!next);
      toast.error(err instanceof Error ? err.message : "Couldn't save lead alerts");
    }
  }

  const togglePush = (kind: PushPrefKind) => (v: boolean) => relay.change({ push: { [kind]: v } });

  // Everything below saves as it changes; the bid, signature, email and SMS
  // rows are preferences kept by the notification relay.
  const rows = [
    { label: "Push: New Lead in My Trades", desc: "Push alert when a homeowner posts a request in your trades and service area", value: newLead, onChange: toggleNewLead },
    ...(push ? [
      { label: "Push: Bid Accepted",          desc: "When a homeowner accepts one of your quotes",                   value: push.bid_accepted,                      onChange: togglePush("bid_accepted") },
      { label: "Push: Bid Not Selected",      desc: "When a homeowner accepts another contractor's quote",           value: push.bid_declined,                      onChange: togglePush("bid_declined") },
      { label: "Push: Job Pending Signature", desc: "When a homeowner signs off on a job and it needs your signature", value: push.job_awaiting_contractor_signature, onChange: togglePush("job_awaiting_contractor_signature") },
    ] : []),
    ...emailRows(relay, [
      { key: "new_lead",    label: "Email: New Lead",    desc: "Email when a matching quote request is posted" },
      { key: "bid_outcome", label: "Email: Bid Outcome", desc: "Email when a bid is accepted or closed" },
      { key: "visits",      label: "Email: Visit Times", desc: "When a homeowner books, cancels or asks for other times, and a reminder the day before" },
      { key: "payments",    label: "Email: Payments",    desc: "When a homeowner pays you in the app, and when the money is on its way to your bank" },
    ]),
  ];
  const hasSms = !!relay.state?.channels.sms;

  return (
    <div>
      <SectionHeading>Notifications</SectionHeading>
      <BrowserPushRow />
      {rows.map((r, i) => <ToggleRow key={r.label} {...r} last={!hasSms && i === rows.length - 1} />)}
      <SmsAlertsRow relay={relay} desc="Texts when a bid is accepted or a job needs your signature." last />
    </div>
  );
}

function NotificationsTab() {
  const relay = useRelayPrefs();
  const [pulseEnabled,  setPulseEnabled]  = useState(() =>
    localStorage.getItem("homegentic_pulse_enabled") !== "false"
  );
  const [scoreAlerts,   setScoreAlerts]   = useState(() =>
    localStorage.getItem("homegentic_score_alerts") !== "false"
  );

  // These two are dashboard features kept in this browser.
  function setLocal(key: string, set: (v: boolean) => void) {
    return (v: boolean) => {
      set(v);
      localStorage.setItem(key, v ? "true" : "false");
    };
  }

  const rows = [
    { label: "Dashboard: Home Pulse tips", desc: "Maintenance tips on your dashboard, in this browser", value: pulseEnabled, onChange: setLocal("homegentic_pulse_enabled", setPulseEnabled) },
    { label: "Score Change Alerts",   desc: "Banner when your HomeGentic Score increases", value: scoreAlerts,  onChange: setLocal("homegentic_score_alerts", setScoreAlerts) },
    ...(relay.state ? [
      { label: "Push: Possible Product Recalls", desc: "When a CPSC recall may cover an appliance you saved (also in the weekly email)", value: relay.state.prefs.push.product_recall !== false, onChange: (v: boolean) => relay.change({ push: { product_recall: v } }) },
    ] : []),
    ...emailRows(relay, [
      { key: "job_verified",   label: "Email: Job Verified",   desc: "When a contractor signs off and a job is verified" },
      { key: "quote_received", label: "Email: Quote Received", desc: "When a contractor submits a quote" },
      { key: "job_updates",    label: "Email: Job Updates",    desc: "When a job needs your signature or a sensor opens one" },
      { key: "weekly_pulse",   label: "Email: Weekly Home Pulse", desc: "Mondays: jobs to sign, possible recalls, warranties ending, aging systems and the season's jobs" },
      { key: "showing_requests", label: "Email: Showing Requests", desc: "When a buyer asks to see a home you're selling yourself" },
      { key: "visits",         label: "Email: Visit Times",    desc: "When a contractor offers visit times or cancels, and a reminder the day before" },
      { key: "payments",       label: "Email: Payments",       desc: "A receipt when you pay a contractor in the app, or a note if the payment fails" },
      { key: "getting_started", label: "Email: Getting Started", desc: "A welcome when you add your first home, then up to two setup tips that week. The tips also come as app notifications on a phone with HomeGentic's notifications on" },
      { key: "verification",   label: "Email: Ownership Verification", desc: "When HomeGentic verifies your ownership document, or can't" },
    ]),
  ];
  const hasSms = !!relay.state?.channels.sms;

  return (
    <div>
      <SectionHeading>Notifications</SectionHeading>
      <BrowserPushRow />
      {rows.map((r, i) => <ToggleRow key={r.label} {...r} last={!hasSms && i === rows.length - 1} />)}
      <SmsAlertsRow relay={relay} desc="Texts when a job needs your signature or a sensor detects a problem." last />
    </div>
  );
}

// ── Privacy tabs ──────────────────────────────────────────────────────────────

function PrivacyIntro() {
  return (
    <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, lineHeight: 1.6, marginBottom: "0.5rem" }}>
      Changes save as you make them.
    </p>
  );
}

/** Shown under privacy switches that couldn't be loaded, so they stay off-limits. */
function PrivacyLoadError() {
  return (
    <p role="alert" style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.muted, marginTop: "0.75rem" }}>
      Couldn't load your privacy settings. Reload the page to try again.
    </p>
  );
}

/**
 * Everything the account holds (services/dataExport.ts): a ZIP of data.json
 * and the photo files. Shared by the homeowner and contractor Privacy tabs.
 */
function ExportDataSection() {
  const [step, setStep] = useState<string | null>(null);

  const handleExport = async () => {
    setStep("starting");
    try {
      const { buildExportZip } = await import("@/services/dataExport");
      const { zip, failed } = await buildExportZip((s) => setStep(s));
      const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `homegentic-export-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      if (failed.length) toast.error(`Downloaded, but these parts couldn't be read: ${failed.slice(0, 5).join(", ")}${failed.length > 5 ? "…" : ""}. Try again later.`);
      else toast.success("Export downloaded");
    } catch (err) {
      toast.error(err instanceof Error ? `Export failed: ${err.message}` : "Export failed");
    } finally {
      setStep(null);
    }
  };

  return (
    <>
      <SectionHeading>Export Your Data</SectionHeading>
      <p style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, fontWeight: 300, lineHeight: 1.6, marginBottom: "1rem" }}>
        Download everything your account holds as a ZIP file: your profile and plan, your homes and everything recorded on them (jobs, rooms, schedule, bills, recurring services, smart-home devices, report links), your photos, quotes, listings, and contractor or agent profile. It also has a printable house history and a spreadsheet of jobs for each home, and a signed copy of each report you shared that anyone can check, with or without HomeGentic. You can export it at any time, whatever plan you're on.
      </p>
      <Button loading={step !== null} onClick={handleExport} icon={<Download size={13} />} variant="outline">
        Download My Data (ZIP)
      </Button>
      {step && (
        <p role="status" style={{ fontFamily: V2_FONTS.body, fontSize: "0.8125rem", color: V2_COLORS.muted, marginTop: "0.5rem" }}>
          Reading {step}…
        </p>
      )}
    </>
  );
}

function ContractorPrivacyTab() {
  const [privacy,    setPrivacy]    = useState<ProfilePrivacy | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  // What the switches show, and what the canister last confirmed.
  const shown = useRef<ProfilePrivacy | null>(null);
  const saved = useRef<ProfilePrivacy | null>(null);
  // One save at a time: two update calls in flight can land in either order.
  const saving = useRef(false);

  useEffect(() => {
    let live = true;
    contractorService.getMyProfilePrivacy()
      .then((p) => { if (live) { shown.current = saved.current = p; setPrivacy(p); } })
      .catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, []);

  // Sends what the switches show until the canister has it, one save at a
  // time; on a failed save, goes back to the last saved set.
  const flush = async () => {
    if (saving.current) return;
    saving.current = true;
    while (shown.current && shown.current !== saved.current) {
      const next = shown.current;
      try {
        await contractorService.setProfilePrivacy(next);
        saved.current = next;
      } catch (err) {
        shown.current = saved.current;
        setPrivacy(saved.current);
        toast.error(err instanceof Error ? err.message : "Couldn't save privacy settings");
        break;
      }
    }
    saving.current = false;
  };

  // Each switch saves as it changes (sending every switch as it then stands).
  const change = (key: keyof ProfilePrivacy) => (v: boolean) => {
    if (!shown.current) return;
    shown.current = { ...shown.current, [key]: v };
    setPrivacy(shown.current);
    void flush();
  };

  const p = privacy ?? DEFAULT_PROFILE_PRIVACY;
  const rows = [
    { label: "Listed in the Directory", desc: "Appear when homeowners browse or search for contractors. Off: you're left out of the directory, but homeowners still see your profile on quotes you send.", value: p.listed,            onChange: change("listed") },
    { label: "Show Trust Score",        desc: "Show your trust score on your public profile and directory card",                                                                                 value: p.showTrustScore,    onChange: change("showTrustScore") },
    { label: "Show Jobs Completed",     desc: "Show your completed job count and verified work portfolio on your public profile and directory card",                                             value: p.showJobsCompleted, onChange: change("showJobsCompleted") },
  ];

  return (
    <div>
      <SectionHeading>Privacy</SectionHeading>
      <PrivacyIntro />
      {rows.map((r, i) => <ToggleRow key={r.label} {...r} disabled={!privacy} last={i === rows.length - 1} />)}
      {loadFailed && <PrivacyLoadError />}

      <SectionDivider />
      <ExportDataSection />

      <SectionDivider />
      <DeleteAccountSection />
    </div>
  );
}

function PrivacyTab() {
  const [publicReport, setPublicReport] = useState<boolean | null>(null);
  const [loadFailed,   setLoadFailed]   = useState(false);

  useEffect(() => {
    let live = true;
    reportService.getAllowPublicReports()
      .then((v) => { if (live) setPublicReport(v); })
      .catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, []);

  // Saved to the report canister, which then enforces it on every share link.
  async function togglePublicReport(next: boolean) {
    if (publicReport === null) return;
    setPublicReport(next);
    try {
      await reportService.setAllowPublicReports(next);
    } catch (err) {
      setPublicReport(!next);
      toast.error(err instanceof Error ? err.message : "Couldn't save privacy settings");
    }
  }


  return (
    <div>
      <SectionHeading>Privacy</SectionHeading>
      <PrivacyIntro />
      <ToggleRow
        label="Public HomeGentic Report"
        desc="Anyone with one of your report links can view it without signing in. Off: viewers must sign in to HomeGentic first, on links you've already shared too."
        value={publicReport ?? true}
        onChange={togglePublicReport}
        disabled={publicReport === null}
        last
      />
      {loadFailed && <PrivacyLoadError />}

      <SectionDivider />
      <SectionHeading>Contractors' assistants</SectionHeading>
      <AgentOffersSetting />

      <SectionDivider />
      <CostSharingSettings />

      <SectionDivider />
      <ExportDataSection />

      <SectionDivider />
      <DeleteAccountSection />
    </div>
  );
}
