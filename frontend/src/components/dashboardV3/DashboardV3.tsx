/**
 * DashboardV3 — voice-first, left-rail rebuild of the homeowner dashboard.
 *
 * Implements the "HomeGentic Dashboard v3 left nav" design (Claude Design
 * handoff bundle): a resting score/pulse stage, a left rail of record
 * panels that rise on demand, a bottom ask bar that routes typed queries
 * to a panel and hands the mic to the real voice agent, and action CTAs
 * that open the app's existing real modals (Add Room, Log Job, Request
 * Quote, Recurring Service, Upgrade, Init Listing) plus two new ones for
 * flows the app didn't have a home for yet (award a bid, chase a
 * countersignature).
 *
 * The resting stage opens with a home brief (homeBrief.ts): the few things
 * that need the owner today, ranked from real data. A decision question
 * about a system ("should I replace my water heater?") gets an answer card
 * (answerCards.ts) that combines the forecast, local prices, the owner's
 * bills and the contractor directory instead of a single panel.
 *
 * All data is real — see panelData.ts. Nothing here is demo/mock copy.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { useAddPropertyStore } from "@/store/addPropertyStore";
import { useAuthStore } from "@/store/authStore";
import { PlanReviewCard, planHomeAddress } from "./PlanReviewCard";
import { ApprovalCard } from "./ApprovalCard";
import { OptionsCard } from "./OptionsCard";
import { AssistantExamples } from "@/components/assistant/AssistantExamples";
import { matchTaskQuery, TASK_KINDS, TASK_LABELS } from "@/services/assistantPlan";
import { usePropertySummary } from "@/hooks/usePropertySummary";
import { useJobSummary } from "@/hooks/useJobSummary";
import { useQuoteSummary } from "@/hooks/useQuoteSummary";
import { useMaintenanceSchedule } from "@/hooks/useMaintenanceSchedule";
import { useScoreTracking } from "@/hooks/useScoreTracking";
import { usePropertyRooms } from "@/hooks/usePropertyRooms";
import { useSubscription } from "@/hooks/useSubscription";
import { useVoiceAgent } from "@/hooks/useVoiceAgent";
import { useActivityFeed } from "@/hooks/useActivityFeed";
import { journeyTimings } from "@/services/journeyTimings";
import {
  computeScoreWithDecay, computeBreakdown, getScoreGrade, premiumEstimate, isCertified,
} from "@/services/scoreService";
import { getAllDecayEvents, getAtRiskWarnings, getTotalDecay } from "@/services/scoreDecayService";
import { getWeeklyPulse } from "@/services/pulseService";
import { getRecentScoreEvents } from "@/services/scoreEventService";
import { sensorService, type SensorDevice, type SensorEvent } from "@/services/sensor";
import { peopleService, type PersonAccess } from "@/services/people";
import { buildForecastUrl } from "@/services/instantForecast";
import { estimateSystems } from "@/services/systemAgeEstimator";
import { billService } from "@/services/billService";
import { buildBillsForecast, type Insight } from "@/services/billsForecast";
import { getPriceBenchmark, type PriceBenchmarkResult } from "@/services/priceBenchmark";
import { contractorService } from "@/services/contractor";
import { askUrl, connectorsLive, isConnectorConnected } from "@/services/aiConnectors";

import { LogJobModal } from "@/components/LogJobModal";
import { RequestQuoteModal } from "@/components/RequestQuoteModal";
import { AddRoomModal } from "@/components/AddRoomModal";
import RecurringServiceCreateModal from "@/components/RecurringServiceCreateModal";
import UpgradeModal from "@/components/UpgradeModal";
import InitListingModal from "@/components/InitListingModal";
import { ActivityFeedDrawer } from "@/components/ActivityFeedDrawer";
import { UserMenuPopover } from "@/components/UserMenuPopover";
import type { PlanTier } from "@/services/payment";

import { AwardBidModal } from "./AwardBidModal";
import { ChaseSignatureModal } from "./ChaseSignatureModal";
import { HG_EASE } from "./theme";
import { BUTTON_RESET } from "@/theme";
import { BrandMark, HeaderDivider, RailChipCount, railChipStyle, RAIL_WIDTH } from "./chrome";
import { SellPromptCard } from "@/components/SellPromptCard";
import { buildPanels, CTA_FLOW, PANEL_ORDER, type PanelCtx } from "./panelData";
import { buildHomeBrief, type BriefTone } from "./homeBrief";
import { roomService } from "@/services/room";
import { recallItems, checkRecalls, type RecallMatch } from "@/services/recalls";
import { moveInPlanService, type MoveInPlan } from "@/services/moveInPlan";
import { jobInboxService } from "@/services/jobInbox";
import { houseGuideService, type HouseGuide } from "@/services/houseGuide";
import { insurancePolicyService } from "@/services/insurancePolicy";
import { buildMoveInSteps, moveInProgress } from "@/services/moveInSteps";
import { buildSystemAnswer, matchSystemQuestion, SYSTEM_SERVICE_TYPE, type FactTone } from "./answerCards";
import type { FlowKey, PanelData, PanelKey, PanelRow } from "./types";

// Pure page links (no in-page panel) that the app-wide sidebar normally
// carries — kept here since the dashboard hides that sidebar (it has its
// own richer left rail) and would otherwise strand these destinations.
// PEOPLE isn't here: on Pro it's a full rail panel (see PANEL_ORDER); on
// Free/Basic it's rendered as a locked upsell tile instead (see the rail
// map below) rather than a plain link, since shared access is Pro-only.
const PAGE_LINKS: { label: string; to: string }[] = [
  { label: "CONTRACTORS", to: "/contractors" },
];

// Mirrors Layout.tsx's TIER_PROPERTY_LIMIT — Free/Basic get 1 property,
// Pro gets 20. Duplicated locally rather than shared since Layout
// keeps its own copy too (see services/agentTools.ts for a third).
const TIER_PROPERTY_LIMIT: Partial<Record<PlanTier, number>> = {
  Free: 1, Pro: 20,
};

// ── Keyword routing for the ask bar's typed search ──────────────────────────

const KEYS: { k: PanelKey; words: string[] }[] = [
  { k: "forecast", words: ["ten years", "10 years", "forecast", "decade", "budget", "set aside", "reserve", "replace"] },
  { k: "people", words: ["who else", "access", "shared", "spouse", "wife", "husband", "manager", "viewer", "invite", "property manager", "revoke"] },
  { k: "safety", words: ["safe", "security", "alarm", "smoke", "detector", "lock", "camera"] },
  { k: "awaiting", words: ["approve", "awaiting", "pending", "waiting on me"] },
  { k: "activity", words: ["activity", "history", "recent", "what changed"] },
  { k: "rooms", words: ["room", "zone", "garage", "attic", "kitchen", "bath", "bedroom", "laundry"] },
  { k: "billing", words: ["bill", "plan", "subscription", "invoice", "charge", "card", "upgrade", "credits"] },
  { k: "sensors", words: ["leak", "leaking", "sensor", "wet", "water heater", "humidity", "device"] },
  { k: "spend", words: ["spend", "spent", "cost", "money", "budget", "paid", "how much"] },
  { k: "score", words: ["score", "grade", "points", "rating"] },
  { k: "market", words: ["worth", "value", "sell", "sale", "resale", "market", "comp"] },
  { k: "maint", words: ["due", "upcoming", "maintenance", "service", "schedule", "gutter"] },
  { k: "docs", words: ["document", "receipt", "permit", "warranty", "proof"] },
  { k: "pros", words: ["contractor", "pro", "crew", "countersign"] },
  { k: "jobs", words: ["job", "bid", "quote", "roof", "posted"] },
  { k: "property", words: ["property", "house", "home", "built", "age", "depreciation"] },
];

/** The panel a question is about, offered as a shortcut under the assistant's answer. */
function routeQuery(q: string): PanelKey | null {
  const low = q.toLowerCase();
  const hit = KEYS.find((e) => e.words.some((w) => low.indexOf(w) > -1));
  return hit ? hit.k : null;
}

const titleCase = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

// ── Small presentational bits ────────────────────────────────────────────────

const BRIEF_DOT: Record<BriefTone, string> = {
  urgent: "var(--hg-bad)", action: "#2B34FF", money: "var(--hg-warn)", info: "var(--hg-dim)", setup: "var(--hg-blue-soft)",
};
const FACT_TONE: Record<FactTone, string> = {
  good: "var(--hg-good)", warn: "var(--hg-warn)", bad: "var(--hg-bad)", neutral: "var(--hg-ink-2)",
};

function Dot({ color, style }: { color: string; style?: React.CSSProperties }) {
  return <div style={{ width: 5, height: 5, borderRadius: "50%", background: color, flexShrink: 0, ...style }} />;
}

function Row({ row, index, rise }: { row: PanelRow; index: number; rise: string }) {
  return (
    <div
      onClick={row.onTap}
      role={row.onTap ? "button" : undefined}
      tabIndex={row.onTap ? 0 : undefined}
      onKeyDown={row.onTap ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); row.onTap!(); } } : undefined}
      style={{
        display: "flex", alignItems: "center", gap: 20, padding: "13px 2px",
        borderBottom: "1px solid var(--hg-line)",
        animation: `${rise} .5s ${HG_EASE} ${(0.05 + index * 0.05).toFixed(2)}s both`,
        cursor: row.onTap ? "pointer" : "default",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ font: "600 14.5px/1.3 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)" }}>{row.lead}</div>
        <div style={{ font: "400 11.5px/1.4 'JetBrains Mono',monospace", color: "var(--hg-muted)", marginTop: 6 }}>{row.sub}</div>
        {row.hasBar && (
          <div style={{ height: 5, borderRadius: 100, background: "var(--hg-line)", marginTop: 10, overflow: "hidden" }}>
            <div style={{ height: "100%", borderRadius: 100, width: row.pct, background: row.barColor }} />
          </div>
        )}
      </div>
      <div style={{ flex: "none", textAlign: "right" }}>
        <div style={{ font: "600 14.5px/1.3 'Hanken Grotesk',sans-serif", color: row.tone ?? "var(--hg-ink-2)", whiteSpace: "nowrap" }}>{row.right}</div>
        {row.rightSub && <div style={{ font: "400 11px/1.3 'JetBrains Mono',monospace", color: "var(--hg-muted)", marginTop: 6, whiteSpace: "nowrap" }}>{row.rightSub}</div>}
      </div>
      {row.hasActions && (
        <div style={{ flex: "none", display: "flex", gap: 6 }}>
          <button onClick={(e) => { e.stopPropagation(); row.approve?.(); }} style={{ minHeight: 34, padding: "0 14px", borderRadius: 100, background: "#2B34FF", border: "1.5px solid #2B34FF", font: "600 12.5px/1 'Hanken Grotesk',sans-serif", color: "#FCFCFD", cursor: "pointer" }}>Approve</button>
          <button onClick={(e) => { e.stopPropagation(); row.decline?.(); }} style={{ minHeight: 34, padding: "0 12px", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", font: "600 12.5px/1 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", cursor: "pointer" }}>Decline</button>
        </div>
      )}
    </div>
  );
}

// ── Main component ───────────────────────────────────────────────────────────

const DASHBOARD_PAGE = { page: { path: "/dashboard", label: "Dashboard" } };

export function DashboardV3() {
  const navigate = useNavigate();
  const { open: openAddProp } = useAddPropertyStore();
  const { principal, profile } = useAuthStore();
  const { properties, loading: propLoading } = usePropertySummary();

  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(null);
  const activePropertyId = selectedPropertyId ?? (properties.length > 0 ? String(properties[0].id) : null);
  const activeProperty = activePropertyId ? properties.find((p) => String(p.id) === activePropertyId) ?? null : null;

  const jobSummary = useJobSummary(properties, propLoading);
  const { quoteRequests, bidCountMap, reload: reloadQuotes } = useQuoteSummary();
  const { recurringServices, visitLogMap, systemAges } = useMaintenanceSchedule(properties, propLoading, activePropertyId);
  const loading = propLoading || jobSummary.loading;
  // How long the dashboard takes to show the home (journeyTimings.ts).
  const [endLoadTiming] = useState(() => journeyTimings.start("dashboard"));
  useEffect(() => { if (!loading) endLoadTiming(true); }, [loading, endLoadTiming]);
  const { allJobs, pendingProposals } = jobSummary;
  const jobs = activePropertyId ? allJobs.filter((j) => j.propertyId === activePropertyId) : allJobs;

  const decayEvents = React.useMemo(() => (!loading ? getAllDecayEvents(jobs, systemAges, Date.now()) : []), [jobs, systemAges, loading]);
  const atRiskWarnings = React.useMemo(() => (!loading ? getAtRiskWarnings(jobs, systemAges, Date.now()) : []), [jobs, systemAges, loading]);
  const totalDecay = getTotalDecay(decayEvents);
  const score = activeProperty ? computeScoreWithDecay(jobs, [activeProperty], totalDecay) : 0;
  const grade = getScoreGrade(score);
  const breakdown = React.useMemo(() => computeBreakdown(jobs, activeProperty ? [activeProperty] : []), [jobs, activeProperty]);
  const premium = React.useMemo(() => premiumEstimate(score), [score]);
  const { scoreHistory } = useScoreTracking(activePropertyId, score, loading);
  const pulseTip = React.useMemo(() => getWeeklyPulse(properties, jobs), [properties, jobs]);
  const scoreEvents = React.useMemo(() => (!loading ? getRecentScoreEvents(jobs, activeProperty ? [activeProperty] : []) : []), [jobs, activeProperty, loading]);
  const certified = isCertified(score, jobs) || activeProperty?.verificationLevel === "Premium";

  const { rooms } = usePropertyRooms(activePropertyId ?? undefined);
  const { userTier, expiresAt: subExpiresAt, cancelledAt: subCancelledAt } = useSubscription();
  const isPro = userTier === "Pro";
  const atPropertyLimit = properties.length >= (TIER_PROPERTY_LIMIT[userTier] ?? Infinity);
  // Pro is the top homeowner tier with nothing higher to offer —
  // let the add-property flow surface its own at-capacity message instead
  // of an upgrade modal with nowhere to go (mirrors Layout.tsx's old
  // sidebar button, which this replaces now that the sidebar is hidden here).
  const handleAddProperty = () => {
    if (atPropertyLimit && userTier !== "Pro") {
      setFlow("upgrade");
    } else {
      openAddProp();
    }
  };

  const [sensorDevices, setSensorDevices] = useState<SensorDevice[]>([]);
  const [sensorAlerts, setSensorAlerts] = useState<SensorEvent[]>([]);
  // A failed load must not read as "0 devices": the panel offers a retry instead.
  const [sensorsFailed, setSensorsFailed] = useState(false);
  const [sensorAttempt, setSensorAttempt] = useState(0);
  React.useEffect(() => {
    setSensorsFailed(false);
    if (!activePropertyId) return;
    let cancelled = false;
    Promise.all([
      sensorService.getDevicesForProperty(activePropertyId),
      sensorService.getPendingAlerts(activePropertyId),
    ]).then(([devices, alerts]) => {
      if (cancelled) return;
      setSensorDevices(devices);
      setSensorAlerts(alerts);
    }).catch(() => { if (!cancelled) setSensorsFailed(true); });
    return () => { cancelled = true; };
  }, [activePropertyId, sensorAttempt]);

  // Shared access is Pro-only (PeoplePage.tsx's own UpgradeGate, and the
  // tier check in inviteManager() on the backend) — only load it for
  // paying tiers so a Free/Basic account never fires the call.
  const [people, setPeople] = useState<PersonAccess[] | null>(null);
  React.useEffect(() => {
    if (!isPro || !activePropertyId) { setPeople(null); return; }
    peopleService.getPeople(activePropertyId).then(setPeople).catch(() => setPeople(null));
  }, [isPro, activePropertyId]);

  const voice = useVoiceAgent(DASHBOARD_PAGE);
  const feed = useActivityFeed(properties, jobSummary.loading ? undefined : allJobs);

  // Possible CPSC recalls for the active property's appliances (best effort).
  const [recalls, setRecalls] = useState<RecallMatch[]>([]);
  React.useEffect(() => {
    setRecalls([]);
    if (!activePropertyId) return;
    let live = true;
    roomService.getRoomsByProperty(activePropertyId)
      .then((rooms) => checkRecalls(recallItems(rooms)))
      .then((m) => { if (live) setRecalls(m); })
      .catch(() => { /* no rooms or Worker unreachable: no recall line */ });
    return () => { live = false; };
  }, [activePropertyId]);

  // #712: the active property's move-in plan (a buyer gets one on claiming a
  // home), with the guide and policy that can tick its steps off.
  const [moveIn, setMoveIn] = useState<{ plan: MoveInPlan; guide: HouseGuide | null; carrier: string | null } | null>(null);
  React.useEffect(() => {
    setMoveIn(null);
    if (!activePropertyId) return;
    let live = true;
    moveInPlanService.get(activePropertyId)
      .then(async (plan) => {
        if (!plan) return;
        const [guide, policy] = await Promise.all([
          houseGuideService.get(activePropertyId).catch(() => null),
          insurancePolicyService.get(activePropertyId).catch(() => null),
        ]);
        if (live) setMoveIn({ plan, guide, carrier: policy?.carrier ?? null });
      })
      .catch(() => { /* no plan line */ });
    return () => { live = false; };
  }, [activePropertyId]);

  // System ages and bill patterns feed both the home brief and answer cards.
  const systems = useMemo(
    () => (activeProperty ? estimateSystems(Number(activeProperty.yearBuilt), activeProperty.state, systemAges) : []),
    [activeProperty, systemAges],
  );
  const [billInsights, setBillInsights] = useState<Insight[]>([]);
  const [hasBills, setHasBills] = useState(false);
  React.useEffect(() => {
    setBillInsights([]);
    setHasBills(false);
    if (!activePropertyId) return;
    let cancelled = false;
    Promise.all([
      billService.getBillsForProperty(activePropertyId),
      billService.getRecurringExpensesForProperty(activePropertyId),
    ]).then(([bills, expenses]) => {
      if (cancelled) return;
      setHasBills(bills.length > 0);
      setBillInsights(buildBillsForecast(bills, expenses).insights);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [activePropertyId]);

  // The app-wide sidebar (hidden on this page — see DashboardPage.tsx) is
  // where "who am I logged in as, log out, manage plan" normally lives.
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!userMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [userMenuOpen]);
  const displayName = profile?.email || (principal ? principal.slice(0, 8) + "…" : "User");

  // ── UI state ────────────────────────────────────────────────────────────
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [activeKey, setActiveKey] = useState<PanelKey | null>(null);
  const [query, setQuery] = useState("");
  const [showExamples, setShowExamples] = useState(false);
  const askInputRef = useRef<HTMLInputElement>(null);
  // Ctrl/⌘+K opens the assistant on every page; here it's the ask bar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        askInputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const [focus, setFocus] = useState(false);
  const [propsOpen, setPropsOpen] = useState(false);
  const [flow, setFlow] = useState<FlowKey | null>(null);
  const [flash, setFlash] = useState<{ key: PanelKey; text: string } | null>(null);
  const [awardRequestId, setAwardRequestId] = useState<string | null>(null);
  const [chaseJobId, setChaseJobId] = useState<string | null>(null);
  const [quotePrefill, setQuotePrefill] = useState<{ serviceType?: string; description?: string } | undefined>(undefined);

  // Answer card: the system being asked about, plus its two remote lookups.
  const [answerSystem, setAnswerSystem] = useState<string | null>(null);
  const [benchmark, setBenchmark] = useState<PriceBenchmarkResult | null>(null);
  const [proCount, setProCount] = useState<number | null>(null);
  const answerEstimate = answerSystem ? systems.find((s) => s.systemName === answerSystem) ?? null : null;
  React.useEffect(() => {
    setBenchmark(null);
    setProCount(null);
    if (!answerEstimate) return;
    let cancelled = false;
    const serviceType = SYSTEM_SERVICE_TYPE[answerEstimate.systemName] ?? "Other";
    getPriceBenchmark(serviceType, activeProperty?.zipCode ?? "").then((b) => { if (!cancelled) setBenchmark(b); });
    contractorService.getBySpecialty(serviceType)
      .then((pros) => { if (!cancelled) setProCount(pros.length); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [answerEstimate?.systemName, activeProperty?.zipCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const answer = answerEstimate && activeProperty
    ? buildSystemAnswer({
        system: answerEstimate, yearBuilt: Number(activeProperty.yearBuilt), zipCode: activeProperty.zipCode,
        billInsights, hasBills, benchmark, proCount,
      })
    : null;

  const goPanel = (k: PanelKey) => {
    voice.reset();
    setAnswerSystem(null);
    setActiveKey(k);
    setQuery("");
  };
  const openFlow = (k: FlowKey) => {
    if (k === "bids") {
      const withBids = quoteRequests.find((r) => (bidCountMap[r.id] ?? 0) > 0);
      setAwardRequestId(withBids?.id ?? null);
      if (!withBids) return;
    }
    if (k === "chase") {
      const unsigned = jobs.find((j) => j.contractorName && !j.contractorSigned);
      setChaseJobId(unsigned?.id ?? null);
      if (!unsigned) return;
    }
    setFlow(k);
  };
  const closeFlow = (result?: { key: PanelKey; text: string }) => {
    setFlow(null);
    setAwardRequestId(null);
    setChaseJobId(null);
    setQuotePrefill(undefined);
    if (result) {
      setFlash(result);
      setActiveKey(result.key);
    }
  };

  const ctx: PanelCtx = {
    score, grade, breakdown, premium, zipCode: activeProperty?.zipCode ?? "",
    activeProperty, properties, jobs, pendingProposals, decayEvents, atRiskWarnings, scoreEvents,
    quoteRequests, bidCountMap, recurringServices, visitLogMap, rooms, sensorDevices, sensorAlerts, sensorsFailed,
    systemAges, people,
    planTier: userTier, subExpiresAt, subCancelledAt,
    agentCreditsLeft: voice.creditBalance, agentQuotaExhausted: voice.quotaExhausted,
    goPanel, openFlow, navigate,
    approveProposal: (id) => jobSummary.approveProposal(id),
    declineProposal: (id) => jobSummary.rejectProposal(id),
    approveAll: () => pendingProposals.forEach((p) => jobSummary.approveProposal(p.id)),
  };
  const panels = useMemo(() => buildPanels(ctx), [
    score, grade, breakdown, premium, activeProperty, properties, jobs, pendingProposals,
    decayEvents, atRiskWarnings, scoreEvents, quoteRequests, bidCountMap, recurringServices,
    visitLogMap, rooms, sensorDevices, sensorAlerts, sensorsFailed, systemAges, people,
    userTier, subExpiresAt, subCancelledAt, voice.creditBalance, voice.quotaExhausted,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const activePanel: PanelData | null = activeKey ? panels[activeKey] : null;
  const suggestedPanel = voice.transcript ? routeQuery(voice.transcript) : null;
  const isVoiceActive = voice.state !== "idle" || !!voice.transcript || !!voice.response || !!voice.error;
  const mode: "idle" | "voice" | "panel" | "answer" =
    activePanel ? "panel" : answer ? "answer" : isVoiceActive ? "voice" : "idle";

  // Multi-step assistant tasks (storm prep, claim packet, closing check) need a home and the homeowner's tools.
  const taskHome = activeProperty && profile?.role !== "Contractor"
    ? { id: String(activeProperty.id), address: activeProperty.address }
    : null;
  const startTask = (kind: (typeof TASK_KINDS)[number], said?: string) => {
    if (!taskHome) return;
    setActiveKey(null);
    setAnswerSystem(null);
    setQuery("");
    if (said === undefined) voice.runTask(kind, taskHome);
    else voice.runTask(kind, taskHome, said);
  };

  const submit = () => {
    const q = query.trim();
    if (!q) return;
    // While the approval card is up, what's typed answers it (yes or no).
    if (voice.pendingApproval) {
      setQuery("");
      void voice.ask(q);
      return;
    }
    const task = taskHome ? matchTaskQuery(q) : null;
    if (task) {
      startTask(task, q);
      return;
    }
    const system = matchSystemQuestion(q);
    if (system && systems.some((s) => s.systemName === system)) {
      voice.reset();
      setActiveKey(null);
      setAnswerSystem(system);
      setQuery("");
      return;
    }
    // Everything else goes to the assistant, typed or spoken alike (ease-of-use
    // audit 2026-12-16, E1); the matching panel is offered under its answer.
    setActiveKey(null);
    setAnswerSystem(null);
    setQuery("");
    void voice.ask(q);
  };

  const pendingCount = pendingProposals.length;
  const moveInStatus = useMemo(() => {
    if (!moveIn || !activeProperty || !activePropertyId) return null;
    const steps = buildMoveInSteps({
      propertyId: activePropertyId, city: activeProperty.city, state: activeProperty.state, plan: moveIn.plan,
      guide: moveIn.guide, insuranceCarrier: moveIn.carrier, rooms, recalls, systems,
    });
    return { propertyId: activePropertyId, ...moveInProgress(moveIn.plan, steps) };
  }, [moveIn, activeProperty, activePropertyId, rooms, recalls, systems]);

  // First steps while the active home's record has no jobs.
  const setupStatus = useMemo(() => {
    if (loading || !activePropertyId || jobs.length > 0) return null;
    return {
      propertyId:     activePropertyId,
      systemYearsSet: Object.keys(systemAges).length > 0,
      hasAppliance:   rooms.some((r) => r.fixtures.some((f) => f.brand.trim() !== "" && f.model.trim() !== "")),
      inboxReady:     !!jobInboxService.domain(),
    };
  }, [loading, activePropertyId, jobs.length, systemAges, rooms]);

  const brief = useMemo(() => buildHomeBrief({
    now: new Date(), pendingProposals, sensorAlerts, quoteRequests, bidCountMap, jobs,
    recurringServices, visitLogMap, atRiskWarnings, systems, billInsights, people,
    quotaExhausted: voice.quotaExhausted, recalls, moveIn: moveInStatus, setup: setupStatus,
  }), [pendingProposals, sensorAlerts, quoteRequests, bidCountMap, jobs, recurringServices, visitLogMap,
    atRiskWarnings, systems, billInsights, people, voice.quotaExhausted, recalls, moveInStatus, setupStatus]);

  // ── Header helpers ────────────────────────────────────────────────────────
  const propertyLabel = activeProperty
    ? `${activeProperty.address} · ${activeProperty.city} ${activeProperty.state} ${activeProperty.zipCode}`.toUpperCase()
    : "NO PROPERTY";

  return (
    <div className="hg-v3 hg-v3-viewport" data-theme={theme} style={{ display: "flex", flexDirection: "column", boxSizing: "border-box" }}>
      {/* The layout has no visible page title; this names the page for screen readers. */}
      <h1 className="sr-only">Dashboard</h1>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 16, padding: "14px 24px", flexWrap: "wrap" }}>
        <BrandMark />
        <HeaderDivider />

        <div style={{ position: "relative", flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 9 }}>
          <button type="button" onClick={() => setPropsOpen((o) => !o)} aria-haspopup="true" aria-expanded={propsOpen} aria-label={`${propertyLabel}, switch property`} style={{ ...BUTTON_RESET, minWidth: 0, display: "flex", alignItems: "center", gap: 7, cursor: "pointer", borderRadius: 100, padding: "4px 9px 4px 0" }}>
            <div style={{ minWidth: 0, font: "400 13px/1.3 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-3)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{propertyLabel}</div>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          {certified && (
            <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 5, background: "var(--hg-good-wash)", border: "1px solid var(--hg-good-edge)", borderRadius: 100, padding: "4px 9px" }}>
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--hg-good)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"><path d="m5 13 4.5 4.5L19 7" /></svg>
              <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-good)" }}>CERTIFIED</div>
            </div>
          )}

          {propsOpen && (
            <div style={{ position: "absolute", top: 34, left: 0, zIndex: 20, width: 300, background: "var(--hg-surface)", border: "1px solid var(--hg-line-2)", borderRadius: 16, padding: 7, boxShadow: "0 24px 60px var(--hg-shadow)" }}>
              {properties.map((p) => (
                <button type="button" key={String(p.id)} aria-current={String(p.id) === activePropertyId ? "true" : undefined} onClick={() => { setSelectedPropertyId(String(p.id)); setPropsOpen(false); }} style={{ ...BUTTON_RESET, width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 11px", borderRadius: 11, background: String(p.id) === activePropertyId ? "var(--hg-blue-wash)" : "transparent", cursor: "pointer" }}>
                  <div style={{ width: 6, height: 6, borderRadius: "50%", flex: "none", background: String(p.id) === activePropertyId ? "#2B34FF" : "var(--hg-dim)" }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ font: "600 13px/1.3 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.address}</div>
                    <div style={{ font: "400 9.5px/1 'JetBrains Mono',monospace", letterSpacing: ".1em", color: "var(--hg-muted)", marginTop: 6 }}>
                      {p.city}, {p.state} · {p.verificationLevel.toUpperCase()}
                    </div>
                  </div>
                </button>
              ))}
              <button type="button" onClick={() => { setPropsOpen(false); handleAddProperty(); }} style={{ ...BUTTON_RESET, width: "100%", display: "flex", alignItems: "center", gap: 9, padding: "10px 11px", marginTop: 3, borderTop: "1px solid var(--hg-line)", cursor: "pointer" }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--hg-blue-soft)" strokeWidth="2.4" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                <div style={{ font: "600 12.5px/1 'Hanken Grotesk',sans-serif", color: "var(--hg-blue-ink)" }}>Add a property</div>
              </button>
            </div>
          )}

          <button
            aria-label="Add property"
            title="Add property"
            onClick={handleAddProperty}
            style={{
              flex: "none", width: 26, height: 26, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center",
              border: "1.5px dashed var(--hg-line-2)", background: "transparent", color: "var(--hg-muted)", cursor: "pointer", padding: 0,
            }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        </div>

        {isPro && (
          <button type="button" onClick={() => goPanel("billing")} title="HomeGentic Pro" style={{ ...BUTTON_RESET, flex: "none", display: "flex", alignItems: "center", gap: 7, border: "1.5px solid var(--hg-yel-edge)", background: "var(--hg-yel-wash)", borderRadius: 100, padding: "5px 11px", cursor: "pointer" }}>
            <Dot color="var(--hg-yel)" style={{ animation: "hgHalo 3.4s ease-in-out infinite" }} />
            <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-yel-ink)", whiteSpace: "nowrap" }}>PLUS</div>
          </button>
        )}
        <button type="button" onClick={() => goPanel("billing")} title="AI assistant calls" style={{ ...BUTTON_RESET, display: "flex", alignItems: "center", gap: 7, flex: "none", cursor: "pointer" }}>
          <Dot color={voice.quotaExhausted ? "var(--hg-bad)" : "#FFD23F"} />
          <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)", whiteSpace: "nowrap" }}>
            {voice.quotaExhausted ? "AI CALLS USED UP" : voice.creditBalance != null ? `${voice.creditBalance} AI CALLS LEFT` : "…"}
          </div>
        </button>
        <div style={{ width: 1, height: 16, background: "var(--hg-line)", flex: "none" }} />
        <button type="button" onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} title="Toggle theme" aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"} style={{ ...BUTTON_RESET, flex: "none", display: "flex", alignItems: "center", gap: 7, border: `1.5px solid ${theme === "light" ? "#2B34FF" : "var(--hg-line-2)"}`, background: theme === "light" ? "var(--hg-blue-fill)" : "transparent", borderRadius: 100, padding: "5px 11px", cursor: "pointer" }}>
          <Dot color={theme === "light" ? "#FFD23F" : "var(--hg-dim)"} />
          <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: theme === "light" ? "var(--hg-blue-ink)" : "var(--hg-muted)" }}>{theme === "light" ? "DARK" : "LIGHT"}</div>
        </button>
        <div style={{ width: 1, height: 16, background: "var(--hg-line)", flex: "none" }} />
        <div style={{ display: "flex", alignItems: "center", gap: 8, flex: "none" }}>
          <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#2B34FF" }} />
          <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>WATCHING</div>
        </div>
        <div style={{ width: 1, height: 16, background: "var(--hg-line)", flex: "none" }} />
        <button type="button" onClick={feed.openFeed} title="Activity" aria-label={feed.unread > 0 ? `Activity, ${feed.unread} unread` : "Activity"} style={{ ...BUTTON_RESET, position: "relative", flex: "none", width: 32, height: 32, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--hg-ink-3)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>
          {feed.unread > 0 && (
            <div style={{ position: "absolute", top: 2, right: 2, width: 14, height: 14, borderRadius: "50%", background: "#2B34FF", display: "flex", alignItems: "center", justifyContent: "center", font: "700 9px/1 'Hanken Grotesk',sans-serif", color: "#FCFCFD" }}>
              {feed.unread > 9 ? "9+" : feed.unread}
            </div>
          )}
        </button>
        <div ref={userMenuRef} style={{ position: "relative", flex: "none" }}>
          <button
            aria-label={displayName}
            onClick={() => setUserMenuOpen((o) => !o)}
            style={{ width: 32, height: 32, borderRadius: "50%", background: "var(--hg-blue-fill)", border: "1.5px solid var(--hg-blue-edge)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", font: "700 12px/1 'JetBrains Mono',monospace", color: "var(--hg-blue-ink)", padding: 0 }}
          >
            {(displayName[0] || "U").toUpperCase()}
          </button>
          {userMenuOpen && (
            <UserMenuPopover
              displayName={displayName}
              onClose={() => setUserMenuOpen(false)}
              onUpgrade={() => { setUserMenuOpen(false); setFlow("upgrade"); }}
              anchor="top-right"
            />
          )}
        </div>
      </div>

      {/* ── Body: rail + stage ─────────────────────────────────────────── */}
      <div style={{ flex: "1 1 auto", minHeight: 0, display: "flex", gap: 22, padding: "0 24px" }}>
        <div style={{ flex: "none", width: RAIL_WIDTH, display: "flex", flexDirection: "column", gap: 3, padding: "4px 8px 4px 0" }}>
          {PANEL_ORDER.map((k) => {
            const p = panels[k];
            const on = activeKey === k;
            const showCount = k === "jobs" || k === "maint" || k === "sensors" || k === "forecast" || (k === "people" && isPro) || (k === "awaiting" && pendingCount > 0);
            const locked = k === "people" && !isPro;
            return (
              <button type="button"
                key={k}
                onClick={() => (locked ? setFlow("upgrade") : goPanel(k))}
                aria-pressed={on}
                title={locked ? "Shared access is a Pro feature" : undefined}
                style={{ ...BUTTON_RESET, ...railChipStyle({ on, dashed: locked }), width: "100%" }}
              >
                {p.chip}
                {locked ? (
                  <span style={{ font: "500 9px/1 'JetBrains Mono',monospace", color: "var(--hg-yel-ink)" }}>PRO</span>
                ) : (
                  <RailChipCount on={on}>{showCount ? p.count : ""}</RailChipCount>
                )}
              </button>
            );
          })}
          <div style={{ height: 1, background: "var(--hg-line)", margin: "7px 4px" }} />
          {PAGE_LINKS.map((l) => (
            <button type="button"
              key={l.to}
              onClick={() => navigate(l.to)}
              title={`Open ${l.label.charAt(0)}${l.label.slice(1).toLowerCase()}`}
              style={{ ...BUTTON_RESET, ...railChipStyle({ dashed: true }), width: "100%" }}
            >
              {l.label}
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M7 17 17 7M9 7h8v8" /></svg>
            </button>
          ))}
        </div>

        <div style={{ flex: 1, minWidth: 0, overflowY: "auto", display: "flex", flexDirection: "column", alignItems: "center" }}>
          <div style={{ width: "100%", maxWidth: 820, flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", justifyContent: "flex-start", padding: "2px 0" }}>

            {mode === "idle" && (
              <div style={{ margin: "auto 0" }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: 28 }}>
                  <div style={{ flex: "none" }}>
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>HOMEGENTIC SCORE</div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 12 }}>
                      <div style={{ font: "800 clamp(34px,5.2vw,52px)/1 'Bricolage Grotesque',system-ui,sans-serif", color: "var(--hg-ink)", letterSpacing: "-.04em" }}>{loading ? "—" : score}</div>
                      <div style={{ font: "500 14px/1 'JetBrains Mono',monospace", color: "var(--hg-muted)" }}>/ 100</div>
                      <div style={{ font: "500 11px/1 'JetBrains Mono',monospace", letterSpacing: ".08em", background: "var(--hg-blue-fill)", color: "var(--hg-blue-ink)", border: "1px solid var(--hg-blue-edge)", borderRadius: 100, padding: "6px 10px" }}>{grade}</div>
                    </div>
                  </div>
                  {scoreHistory.length > 1 && (
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>SCORE TREND</div>
                      <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 34, marginTop: 11 }}>
                        {scoreHistory.slice(-12).map((h, i, arr) => (
                          <div key={i} style={{ width: 11, flex: "none", borderRadius: 2, height: `${Math.max((h.score / 100) * 100, 16)}%`, background: i === arr.length - 1 ? "var(--hg-trend-last)" : "var(--hg-trend)" }} />
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ font: "400 13px/1.5 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", marginTop: 10, maxWidth: 600 }}>
                  {premium ? `Well-documented homes at grade ${grade} can sell for roughly $${premium.low.toLocaleString()}–$${premium.high.toLocaleString()} more. Illustrative range, not a figure for your ZIP.` : "Log jobs to unlock resale value insights."}
                </div>

                <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-blue-ink)", marginTop: 26 }}>
                  HOME PULSE{activeProperty ? ` · ${activeProperty.city?.toUpperCase()}` : ""}
                </div>
                <div style={{ font: "700 clamp(24px,3.6vw,34px)/1.1 'Bricolage Grotesque',system-ui,sans-serif", color: "var(--hg-ink)", letterSpacing: "-.03em", marginTop: 12 }}>
                  {pendingCount > 0 ? (pendingCount === 1 ? "One job is waiting on your approval." : `${pendingCount} jobs are waiting on your approval.`) : (pulseTip?.headline ?? "Nothing needs you today.")}
                </div>
                <div style={{ font: "400 14px/1.6 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", marginTop: 10, maxWidth: 520 }}>
                  {pulseTip?.detail ?? "Your record is up to date."}
                </div>

                <div data-testid="home-brief" style={{ marginTop: 16, maxWidth: 580, border: "1px solid var(--hg-blue-edge)", background: "var(--hg-blue-wash)", borderRadius: 16, padding: "12px 15px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <div style={{ width: 5, height: 5, borderRadius: "50%", background: "var(--hg-blue-soft)" }} />
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-blue-ink)" }}>YOUR BRIEF</div>
                  </div>
                  <div data-testid="brief-greeting" style={{ font: "600 14px/1.5 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)", marginTop: 9 }}>
                    {brief.greeting}. {brief.summary}
                  </div>
                  {brief.items.map((item) => (
                    <button type="button"
                      key={item.id}
                      onClick={() => (item.href ? window.open(item.href, "_blank", "noopener,noreferrer") : item.path ? navigate(item.path) : item.flow ? openFlow(item.flow) : item.go ? goPanel(item.go) : undefined)}
                      style={{ ...BUTTON_RESET, width: "100%", display: "flex", alignItems: "flex-start", gap: 10, marginTop: 10, cursor: "pointer" }}
                    >
                      <Dot color={BRIEF_DOT[item.tone]} style={{ marginTop: 7 }} />
                      <div style={{ flex: 1, minWidth: 0, font: "400 13.5px/1.5 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)" }}>{item.text}</div>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ flex: "none", marginTop: 5 }}><path d="m9 6 6 6-6 6" /></svg>
                    </button>
                  ))}
                </div>

                {activeProperty && activePropertyId && (
                  <SellPromptCard
                    propertyId={activePropertyId}
                    city={activeProperty.city ?? ""}
                    state={activeProperty.state ?? ""}
                    score={loading ? 0 : score}
                    scoreHistory={scoreHistory}
                  />
                )}
              </div>
            )}

            {mode === "voice" && (
              <div style={{ margin: "auto 0", padding: "6px 0" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 20 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>
                      {voice.state === "listening" ? "LISTENING" : "HOMEGENTIC"}
                    </div>
                    {voice.transcript && (
                      <div style={{ font: "600 15px/1.45 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", marginTop: 10 }}>&ldquo;{voice.transcript}&rdquo;</div>
                    )}
                    {voice.state === "processing" && !voice.response && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 16 }}>
                        {[0, 1, 2].map((i) => (
                          <div key={i} style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--hg-blue-soft)", animation: `hgThink 1.2s ease-in-out ${i * 0.18}s infinite` }} />
                        ))}
                      </div>
                    )}
                    <div aria-live="polite">
                      {voice.response && (
                        <div style={{ font: "700 clamp(21px,3vw,29px)/1.2 'Bricolage Grotesque',system-ui,sans-serif", color: "var(--hg-ink)", letterSpacing: "-.03em", marginTop: 12 }}>{voice.response}</div>
                      )}
                    </div>
                    {(voice.actionLink || suggestedPanel) && voice.state !== "listening" && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 14 }}>
                        {voice.actionLink && (
                          <button type="button" onClick={() => navigate(voice.actionLink!.href)} style={{ minHeight: 36, padding: "0 16px", borderRadius: 100, background: "#2B34FF", border: "none", color: "#fff", font: "600 12.5px/1 'Hanken Grotesk',sans-serif", cursor: "pointer" }}>
                            {voice.actionLink.label}
                          </button>
                        )}
                        {suggestedPanel && (
                          <button type="button" onClick={() => goPanel(suggestedPanel)} aria-label={`Open the ${titleCase(panels[suggestedPanel].chip)} panel`} style={{ minHeight: 36, padding: "0 14px", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", color: "var(--hg-ink-2)", font: "500 11px/1 'JetBrains Mono',monospace", letterSpacing: ".08em", cursor: "pointer" }}>
                            OPEN {panels[suggestedPanel].chip}
                          </button>
                        )}
                      </div>
                    )}
                    {voice.comparison && voice.state !== "listening" && (
                      <OptionsCard comparison={voice.comparison} onNextStep={(q) => void voice.ask(q)} />
                    )}
                    {voice.error && (
                      <div style={{ font: "400 13.5px/1.55 'Hanken Grotesk',sans-serif", color: "var(--hg-bad)", marginTop: 9 }}>{voice.error}</div>
                    )}
                    {voice.fallbackNotice && (
                      <div style={{ font: "400 11px/1.4 'JetBrains Mono',monospace", color: "var(--hg-muted)", marginTop: 9 }}>Agent limit reached — answering via chat.</div>
                    )}
                  </div>
                  <button type="button" onClick={() => voice.reset()} aria-label="Dismiss voice answer" style={{ ...BUTTON_RESET, flex: "none", width: 36, height: 36, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </div>

                {voice.pendingApproval && (
                  <ApprovalCard
                    key={`${voice.pendingApproval.tool}-${voice.pendingApproval.title}`}
                    approval={voice.pendingApproval}
                    canSpeak={voice.isSupported}
                    onApprove={voice.approveAction}
                    onDecline={voice.declineAction}
                  />
                )}
                {voice.pendingPlan && (
                  <PlanReviewCard
                    key={voice.pendingPlan.title}
                    plan={voice.pendingPlan}
                    homeAddress={planHomeAddress(voice.pendingPlan, properties)}
                    onApprove={voice.approvePlan}
                    onDismiss={voice.dismissPlan}
                  />
                )}

                {voice.pendingProposal && (
                  <div style={{ marginTop: 18, border: "1px solid var(--hg-good-edge)", background: "var(--hg-good-wash)", borderRadius: 14, padding: "13px 15px" }}>
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-good)" }}>PROPOSED JOB</div>
                    <div style={{ font: "400 13px/1.5 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)", marginTop: 8 }}>
                      {voice.pendingProposal.serviceType} · {voice.pendingProposal.propertyAddress} · ${(voice.pendingProposal.amountCents / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </div>
                    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                      <button onClick={voice.confirmProposal} style={{ minHeight: 36, padding: "0 16px", borderRadius: 100, background: "#2B34FF", border: "none", color: "#fff", font: "600 12.5px/1 'Hanken Grotesk',sans-serif", cursor: "pointer" }}>Confirm</button>
                      <button onClick={voice.dismissProposal} style={{ minHeight: 36, padding: "0 16px", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", color: "var(--hg-muted)", font: "600 12.5px/1 'Hanken Grotesk',sans-serif", cursor: "pointer" }}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {mode === "answer" && answer && (
              <div data-testid="answer-card" style={{ margin: "auto 0", padding: "6px 0" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 20 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>ANSWER · {answer.systemName.toUpperCase()}</div>
                    <div style={{ font: "700 clamp(21px,3vw,29px)/1.2 'Bricolage Grotesque',system-ui,sans-serif", color: "var(--hg-ink)", letterSpacing: "-.03em", marginTop: 12 }}>{answer.title}</div>
                    <div style={{ font: "400 13.5px/1.55 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", marginTop: 9, maxWidth: 600 }}>{answer.verdict}</div>
                  </div>
                  <button type="button" onClick={() => setAnswerSystem(null)} aria-label="Close answer" style={{ ...BUTTON_RESET, flex: "none", width: 36, height: 36, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </div>

                <div style={{ marginTop: 20, borderTop: "1px solid var(--hg-line)" }}>
                  {answer.facts.map((f, i) => (
                    <Row key={f.label} index={i} rise="hgRiseA" row={{ lead: f.label, sub: f.detail.toUpperCase(), right: f.value, tone: FACT_TONE[f.tone] }} />
                  ))}
                </div>
                <div style={{ font: "400 11px/1.5 'JetBrains Mono',monospace", color: "var(--hg-muted)", marginTop: 12 }}>
                  BUILT FROM {answer.sources.join(" · ").toUpperCase()}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 20 }}>
                  <button type="button"
                    onClick={() => { setQuotePrefill({ serviceType: answer.serviceType, description: answer.quoteDescription }); setFlow("quote"); }}
                    style={{ ...BUTTON_RESET, minHeight: 44, display: "inline-flex", alignItems: "center", padding: "0 1.4rem", borderRadius: 100, background: "#2B34FF", border: "1.5px solid #2B34FF", font: "600 .875rem/1 'Hanken Grotesk',sans-serif", color: "#FCFCFD", cursor: "pointer" }}
                  >
                    Request quotes
                  </button>
                  <button type="button" onClick={() => goPanel("forecast")} style={{ ...BUTTON_RESET, minHeight: 44, display: "inline-flex", alignItems: "center", padding: "0 1.2rem", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", font: "600 .875rem/1 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-3)", cursor: "pointer" }}>
                    See the ten-year forecast
                  </button>
                  {answer.installYearAssumed && activePropertyId && (
                    <button type="button" onClick={() => navigate(`/properties/${activePropertyId}/systems`)} style={{ ...BUTTON_RESET, minHeight: 44, display: "inline-flex", alignItems: "center", padding: "0 1.2rem", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", font: "600 .875rem/1 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-3)", cursor: "pointer" }}>
                      Set when it was installed
                    </button>
                  )}
                </div>
              </div>
            )}

            {mode === "panel" && activePanel && (
              <div style={{ margin: "auto 0", padding: "6px 0" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 20 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>{activePanel.chip}</div>
                    <div style={{ font: "700 clamp(21px,3vw,29px)/1.2 'Bricolage Grotesque',system-ui,sans-serif", color: "var(--hg-ink)", letterSpacing: "-.03em", marginTop: 12 }}>{activePanel.title}</div>
                    <div style={{ font: "400 13.5px/1.55 'Hanken Grotesk',sans-serif", color: "var(--hg-muted)", marginTop: 9, maxWidth: 600 }}>{activePanel.sub}</div>
                  </div>
                  <button type="button" onClick={() => setActiveKey(null)} aria-label="Close panel" style={{ ...BUTTON_RESET, flex: "none", width: 36, height: 36, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--hg-muted)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
                  </button>
                </div>

                {flash && flash.key === activeKey && (
                  <button type="button" onClick={() => setFlash(null)} style={{ ...BUTTON_RESET, width: "100%", display: "flex", alignItems: "center", gap: 11, marginTop: 18, border: "1px solid var(--hg-good-edge)", background: "var(--hg-good-wash)", borderRadius: 14, padding: "11px 15px", cursor: "pointer" }}>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--hg-good)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="m5 13 4.5 4.5L19 7" /></svg>
                    <div style={{ flex: 1, minWidth: 0, font: "400 12.5px/1.45 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-2)" }}>{flash.text}</div>
                    <div style={{ flex: "none", font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>DISMISS</div>
                  </button>
                )}

                <div style={{ marginTop: 20, borderTop: "1px solid var(--hg-line)" }}>
                  {activePanel.rows.map((r, i) => (
                    <Row key={r.id ?? r.lead + i} index={i} rise="hgRiseA" row={{
                      ...r,
                      onTap: r.onTap ?? (r.flow ? () => openFlow(r.flow!) : r.go ? () => goPanel(r.go!) : undefined),
                    }} />
                  ))}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, marginTop: 20 }}>
                  <button type="button"
                    onClick={() => {
                      if (activeKey === "awaiting") { ctx.approveAll(); return; }
                      if (activeKey === "forecast") {
                        if (!activeProperty) return;
                        const url = window.location.origin + buildForecastUrl({ address: activeProperty.address, yearBuilt: Number(activeProperty.yearBuilt), state: activeProperty.state, systemOverrides: systemAges });
                        navigator.clipboard.writeText(url).then(() => toast.success("Forecast link copied.")).catch(() => toast.error("Couldn't copy the link."));
                        return;
                      }
                      if (activeKey === "people") { navigate("/people"); return; }
                      if (activeKey === "billing" && isPro) { navigate("/settings"); return; }
                      if (activeKey === "market") { navigate("/resale-ready"); return; }
                      if (activeKey === "sensors") {
                        if (sensorsFailed) { setSensorAttempt((n) => n + 1); return; }
                        if (sensorDevices.length === 0) { navigate("/sensors"); return; }
                        openFlow("quote");
                        return;
                      }
                      if (activeKey === "spend") { goPanel("docs"); return; }
                      if (activeKey === "activity") { feed.openFeed(); return; }
                      const f = activePanel.ctaFlow ?? CTA_FLOW[activeKey!];
                      if (f) openFlow(f);
                    }}
                    style={{ ...BUTTON_RESET, minHeight: 44, display: "inline-flex", alignItems: "center", padding: "0 1.4rem", borderRadius: 100, background: "#2B34FF", border: "1.5px solid #2B34FF", font: "600 .875rem/1 'Hanken Grotesk',sans-serif", color: "#FCFCFD", cursor: "pointer" }}
                  >
                    {activePanel.cta}
                  </button>
                  <button type="button" onClick={() => setActiveKey(null)} style={{ ...BUTTON_RESET, minHeight: 44, display: "inline-flex", alignItems: "center", padding: "0 1.2rem", borderRadius: 100, background: "transparent", border: "1.5px solid var(--hg-line-2)", font: "600 .875rem/1 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-3)", cursor: "pointer" }}>
                    Back to quiet
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Ask bar ────────────────────────────────────────────────────── */}
      <div style={{ flex: "none", display: "flex", gap: 22, padding: "14px 24px 18px" }}>
        <div style={{ flex: "none", width: RAIL_WIDTH }} />
        <div style={{ flex: 1, minWidth: 0, maxWidth: 820, margin: "0 auto", width: "100%" }}>
          {taskHome && !isVoiceActive && (
            <div role="group" aria-label="Assistant tasks" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 10 }}>
              <span style={{ font: "500 9px/1 'JetBrains Mono',monospace", letterSpacing: ".14em", color: "var(--hg-muted)" }}>TASKS</span>
              {TASK_KINDS.map((kind) => (
                <button
                  key={kind} type="button" onClick={() => startTask(kind)}
                  title="The assistant gathers what it needs (a few AI calls), then shows every change for your OK before anything is saved."
                  style={{ ...BUTTON_RESET, minHeight: 32, padding: "0 12px", borderRadius: 100, background: "var(--hg-fill)", border: "1.5px solid var(--hg-line-2)", font: "600 12px/1 'Hanken Grotesk',sans-serif", color: "var(--hg-ink-3)", cursor: "pointer" }}
                >
                  {TASK_LABELS[kind]}
                </button>
              ))}
            </div>
          )}
          {showExamples && (
            <div style={{ maxHeight: 320, overflowY: "auto", marginBottom: 10, padding: "14px 16px", background: "var(--hg-surface)", border: "1.5px solid var(--hg-line-2)", borderRadius: 16 }}>
              <AssistantExamples
                role={profile?.role}
                onPick={(e) => { setQuery(e); setShowExamples(false); askInputRef.current?.focus(); }}
              />
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 10, background: "var(--hg-fill)", border: `1.5px solid ${focus ? "#2B34FF" : "var(--hg-line-2)"}`, borderRadius: 100, padding: "6px 6px 6px 20px" }}>
            <input
              ref={askInputRef}
              type="text" value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
              onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}
              placeholder="Ask about your home"
              aria-label="Ask about your home"
              data-focus-ring="parent"
              style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", outline: "none", font: "400 15px/1.4 'Hanken Grotesk',sans-serif", color: "var(--hg-ink)", padding: "8px 0" }}
            />
            <button type="button" onClick={() => goPanel("add")} title="Add to the record" aria-label="Add to the record" style={{ ...BUTTON_RESET, flex: "none", width: 44, height: 44, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--hg-fill)", border: "1.5px solid var(--hg-line-2)", cursor: "pointer" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--hg-ink-3)" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            {voice.isSupported && (
              <button type="button"
                onClick={() => (voice.state === "listening" ? voice.stopListening() : voice.startListening())}
                title="Speak"
                aria-label={voice.state === "listening" ? "Stop listening" : "Speak"}
                aria-pressed={voice.state === "listening"}
                style={{ ...BUTTON_RESET, flex: "none", width: 44, height: 44, borderRadius: 100, display: "flex", alignItems: "center", justifyContent: "center", background: voice.state === "listening" ? "#2B34FF" : "var(--hg-blue-fill)", border: `1.5px solid ${voice.state === "listening" ? "#2B34FF" : "var(--hg-blue-edge)"}`, cursor: "pointer" }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={voice.state === "listening" ? "#FCFCFD" : "var(--hg-blue-ink)"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 11a7 7 0 0 1-14 0M12 18v4" /></svg>
              </button>
            )}
          </div>
          <div style={{ font: "400 11px/1.5 'JetBrains Mono',monospace", color: "var(--hg-muted)", marginTop: 9, textAlign: "center" }}>
            {voice.isSupported ? "Type or press the mic" : "Type"} to ask a question or get something done
            {" · "}
            <button
              type="button"
              onClick={() => setShowExamples((v) => !v)}
              aria-expanded={showExamples}
              style={{ ...BUTTON_RESET, font: "inherit", color: "var(--hg-blue-ink)", textDecoration: "underline", cursor: "pointer" }}
            >
              What can I ask?
            </button>
            {/* docs/AI_CONNECTORS.md: offer the user's own assistant before they spend in-app questions. */}
            {connectorsLive() && (isConnectorConnected() ? (
              <>
                {" · or ask in "}
                <a href={askUrl("chatgpt", query)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--hg-blue-ink)" }}>ChatGPT</a>
                {" / "}
                <a href={askUrl("claude", query)} target="_blank" rel="noopener noreferrer" style={{ color: "var(--hg-blue-ink)" }}>Claude</a>
              </>
            ) : (
              <>
                {" · "}
                <button type="button" onClick={() => navigate("/settings?tab=assistants")} style={{ ...BUTTON_RESET, font: "inherit", color: "var(--hg-blue-ink)", textDecoration: "underline", cursor: "pointer" }}>
                  or ask in ChatGPT or Claude
                </button>
              </>
            ))}
          </div>
        </div>
      </div>

      {/* ── Reused real modals ─────────────────────────────────────────── */}
      <LogJobModal
        isOpen={flow === "logJob" || flow === "receipt"}
        onClose={() => closeFlow()}
        onSuccess={() => closeFlow({ key: "docs", text: "Job logged. It joins the record once countersigned." })}
        properties={properties}
      />
      <RequestQuoteModal
        isOpen={flow === "quote"}
        onClose={() => closeFlow()}
        onSuccess={() => { reloadQuotes(); setAnswerSystem(null); closeFlow({ key: "jobs", text: "Quote request posted to verified pros." }); }}
        properties={properties}
        prefill={quotePrefill}
      />
      {activePropertyId && (
        <AddRoomModal
          isOpen={flow === "room"}
          onClose={() => closeFlow()}
          onSuccess={() => closeFlow({ key: "rooms", text: "Room added to the record." })}
          propertyId={activePropertyId}
        />
      )}
      <RecurringServiceCreateModal
        open={flow === "recurring"}
        defaultPropertyId={activePropertyId ?? undefined}
        onClose={() => closeFlow()}
        onSuccess={() => closeFlow({ key: "maint", text: "Recurring service added to the schedule." })}
      />
      <UpgradeModal open={flow === "upgrade"} onClose={() => closeFlow()} />
      {activeProperty && (
        <InitListingModal
          open={flow === "listing"}
          onClose={() => closeFlow()}
          property={activeProperty as any}
          jobs={jobs}
          score={score}
        />
      )}
      <AwardBidModal
        requestId={awardRequestId}
        open={flow === "bids"}
        onClose={() => closeFlow()}
        onAwarded={() => { reloadQuotes(); closeFlow({ key: "jobs", text: "Bid awarded. The other bids on this job are closed." }); }}
      />
      <ChaseSignatureModal
        jobId={chaseJobId}
        jobs={jobs}
        open={flow === "chase"}
        onClose={() => closeFlow()}
        onSent={() => closeFlow({ key: "pros", text: "Reminder sent." })}
      />
      {feed.feedOpen && (
        <ActivityFeedDrawer
          events={feed.events}
          feedLoaded={feed.feedLoaded}
          lastReadAt={feed.lastReadAt}
          onClose={feed.closeFeed}
        />
      )}
    </div>
  );
}
