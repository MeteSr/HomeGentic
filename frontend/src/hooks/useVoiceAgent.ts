import { useState, useRef, useCallback, useEffect } from "react";
import { propertyService } from "../services/property";
import { jobService } from "../services/job";
import { quoteService } from "../services/quote";
import { executeTool, toolActionLabel, type ToolName } from "../services/agentTools";
import type { OptionsComparison } from "../services/compareOptions";
import { useAgentHistory, type AgentAction } from "./useAgentHistory";
import { computeScore, computeBreakdown, getScoreGrade, scoreSuggestions } from "../services/scoreService";
import { getRecentScoreEvents } from "../services/scoreEventService";
import { marketService, jobToSummary } from "../services/market";
import { buildMaintenanceForecast } from "../services/maintenanceForecast";
import { buildScoreTrend } from "../services/scoreTrend";
import { loadHistory } from "../services/scoreService";
import { buildImageUserMessage, fileToBase64, type SupportedImageMimeType } from "../services/imageUtils";
import { useAuthStore } from "../store/authStore";
import { paymentService } from "../services/payment";
import { contractorService } from "../services/contractor";
import { fetchWithAgentSession, aiRefusalMessage } from "../services/agentSession";
import { toolsWithScope } from "@homegentic/shared/capabilities";
import { validatePlan, runPlan, taskRequest, TASK_LABELS, type AssistantPlan, type TaskKind } from "../services/assistantPlan";
import { describeApproval, approvalReply, type ApprovalDetails, type ApprovalHome } from "@homegentic/shared/approvalDetails";

// ── Minimal message types (mirrors Anthropic SDK without importing it) ─────────

type TextBlock       = { type: "text";        text: string };
type ToolUseBlock    = { type: "tool_use";    id: string; name: string; input: Record<string, unknown> };
type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string };
type ContentBlock    = TextBlock | ToolUseBlock | ToolResultBlock;

interface MessageParam {
  role: "user" | "assistant";
  content: string | ContentBlock[];
}

// ── Types ──────────────────────────────────────────────────────────────────────

export type VoiceAgentState =
  | "idle"
  | "listening"
  | "processing"
  | "speaking"
  | "error";

export interface ProactiveAlert {
  type:         "warranty" | "signature" | "quote" | "maintenance" | "proposal";
  message:      string;
  actionLabel?: string;
  href?:        string;
}

export interface PendingProposal {
  proposalId?:     string;  // set after successful proposeJob; undefined = duplicate, needs re-submit
  propertyAddress: string;
  serviceType:     string;
  description:     string;
  amountCents:     number;
  completedDate:   string;
  contractorName?: string;
  duplicateInfo?:  { jobId: string; reason: string };
}

export interface UseVoiceAgentReturn {
  state:              VoiceAgentState;
  transcript:         string;
  response:           string;
  error:              string | null;
  isSupported:        boolean;
  alerts:             ProactiveAlert[];
  history:            AgentAction[];
  pendingImage:       { base64: string; mimeType: string } | null;
  pendingProposal:    PendingProposal | null;
  /** A multi-step task's plan waiting for the user's review; nothing in it has run. */
  pendingPlan:        AssistantPlan | null;
  /** A change the assistant wants to make, waiting for the user's OK; nothing has run. */
  pendingApproval:    PendingApproval | null;
  /** Run the change on the approval card. */
  approveAction:      () => void;
  /** Don't run it; the assistant is told the user declined. */
  declineAction:      () => void;
  creditBalance:      number | null;
  quotaExhausted:     boolean;
  fallbackNotice:     boolean;
  clearHistory:       () => void;
  startListening:     () => void;
  stopListening:      () => void;
  reset:              () => void;
  sendChat:           (text: string) => Promise<void>;
  /** Ask the assistant a typed question (the mic calls the same loop). */
  ask:                (text: string) => Promise<void>;
  /** A link a tool handed back (e.g. where to add photos), shown as a button under the answer. */
  actionLink:         AgentLink | null;
  /** The options compare_options worked out for this answer, shown on the "Your options" card. */
  comparison:         OptionsComparison | null;
  attachImage:        (file: File) => Promise<void>;
  clearImage:         () => void;
  sendImageToAgent:   (userText: string) => void;
  confirmProposal:    () => Promise<void>;
  dismissProposal:    () => void;
  /** Run the plan's steps at these indexes (in plan order); the rest are skipped. */
  approvePlan:        (stepIndexes: number[]) => void;
  /** Decline the whole plan: nothing is saved. */
  dismissPlan:        () => void;
  /** Start a multi-step task (storm prep, claim packet, closing check) for one home. */
  runTask:            (kind: TaskKind, home: { id: string; address: string }, said?: string) => Promise<void>;
  buyCredits:         (packSize: 25 | 100) => Promise<void>;
}

export interface PendingApproval extends ApprovalDetails {
  tool: string;
}

interface AgentLink {
  /** A path inside the app, always starting with a single "/". */
  href:  string;
  label: string;
}

// ── Config ─────────────────────────────────────────────────────────────────────

const PROXY_URL     = (import.meta as any).env?.VITE_VOICE_AGENT_URL  ?? "http://localhost:8787";
const VOICE_API_KEY = (import.meta as any).env?.VITE_VOICE_AGENT_API_KEY ?? "";
const MAX_TURNS    = 5;
/** Earlier question-and-answer pairs sent with a follow-up, so "and the roof?" works. */
const MEMORY_EXCHANGES = 3;
const MEMORY_CHARS     = 2_000;

/**
 * One id per question: the Worker counts the first request that carries it
 * and not the tool round trips that follow (one question = one assistant call).
 */
function newQuestionId(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A tool's link, only when it stays inside the app. */
function agentLinkFrom(data: Record<string, unknown> | undefined): AgentLink | null {
  const link = data?.link as { href?: unknown; label?: unknown } | undefined;
  if (!link || typeof link.href !== "string" || typeof link.label !== "string") return null;
  if (!link.href.startsWith("/") || link.href.startsWith("//") || link.href.includes("\\")) return null;
  return { href: link.href, label: link.label.slice(0, 80) };
}

// ── Context HMAC signing ──────────────────────────────────────────────────────
// Signs the serialised context with VOICE_API_KEY using HMAC-SHA-256.
// The server recomputes and rejects any payload that doesn't match,
// preventing a client from substituting another user's context.
async function signContext(context: object): Promise<string> {
  if (!VOICE_API_KEY) return "";
  const enc     = new TextEncoder();
  const keyData = enc.encode(VOICE_API_KEY);
  const payload = enc.encode(JSON.stringify(context));
  const key     = await crypto.subtle.importKey(
    "raw", keyData, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig     = await crypto.subtle.sign("HMAC", key, payload);
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const MS_PER_MONTH  = 30.44 * 24 * 60 * 60 * 1000;
const NINETY_DAYS   = 90 * 24 * 60 * 60 * 1000;
// 14.4.1 — clamp warranty expiry to prevent Number overflow on extreme inputs
const MAX_EXPIRY_MS = new Date("2100-01-01").getTime();

/** Pure helper — exported for testing (14.4.1). */
export function warrantyExpiryMs(startDateStr: string, warrantyMonths: number): number {
  return Math.min(
    new Date(startDateStr).getTime() + warrantyMonths * MS_PER_MONTH,
    MAX_EXPIRY_MS,
  );
}

// ── Tool confirmation (F-8) ─────────────────────────────────────────────────────
// Tool results can carry third-party text (contractor names, quote notes,
// homeowner job descriptions), so a prompt-injected model could ask for
// state-changing calls the user never intended. Only the tools the capability
// catalogue scopes "read" (packages/shared/src/capabilities.ts) run without
// asking; anything else — including tools added later — needs an explicit OK
// from the user first.
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(toolsWithScope("read"));

export type ToolConfirmationHandler = (
  name: ToolName,
  input: Record<string, unknown>,
  label: string,
) => Promise<boolean> | boolean;

// By default the hook asks with its own approval card (pendingApproval); the
// browser pop-up it replaced showed raw tool input and couldn't be answered by
// voice (ease-of-use audit 2026-12-16, E3).
let confirmOverride: ToolConfirmationHandler | null = null;

/** Replace how side-effecting tool calls are confirmed (tests). Pass null to go back to the approval card. */
export function setToolConfirmationHandler(handler: ToolConfirmationHandler | null): void {
  confirmOverride = handler;
}

function lowerFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** What the assistant says aloud when a spoken question needs the user's OK. */
function spokenApprovalPrompt(a: ApprovalDetails): string {
  return a.tapOnly
    ? `To ${lowerFirst(a.title)}, tap Approve on the card, or say no.`
    : `Should I ${lowerFirst(a.title)}? Say yes or no.`;
}

export function toolNeedsConfirmation(name: string): boolean {
  return !READ_ONLY_TOOLS.has(name);
}

// ── Hook ───────────────────────────────────────────────────────────────────────

/** Where the user is asking from; the assistant uses it for "this home" and "this bill". */
export interface AssistantPage {
  path:  string;
  label: string;
}

/** The home a page shows, from its path: /properties/7…, /my-listing/7. */
function homeIdFromPath(path: string): string | undefined {
  return /^\/(?:properties|my-listing)\/([^/?#]+)/.exec(path)?.[1];
}

export function useVoiceAgent(options: { page?: AssistantPage } = {}): UseVoiceAgentReturn {
  // Read at ask time, so the question carries the page the user is on now.
  const pageRef = useRef<AssistantPage | undefined>(options.page);
  pageRef.current = options.page;
  const [state,           setState]          = useState<VoiceAgentState>("idle");
  const [transcript,      setTranscript]     = useState("");
  const [response,        setResponse]       = useState("");
  const [error,           setError]          = useState<string | null>(null);
  const [alerts,          setAlerts]         = useState<ProactiveAlert[]>([]);
  const [pendingImage,    setPendingImage]   = useState<{ base64: string; mimeType: string } | null>(null);
  const [pendingProposal, setPendingProposal] = useState<PendingProposal | null>(null);
  const [pendingPlan,     setPendingPlan]    = useState<AssistantPlan | null>(null);
  const [actionLink,      setActionLink]     = useState<AgentLink | null>(null);
  const [comparison,      setComparison]     = useState<OptionsComparison | null>(null);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  // The card's details and how to settle it; null when no card is up.
  const approvalRef = useRef<{ details: ApprovalDetails; settle: (ok: boolean) => void } | null>(null);
  // The user's homes from the last context, so the card can show an address.
  const homesRef = useRef<ApprovalHome[]>([]);
  // Starts the mic again to hear the answer to a spoken card.
  const listenForReplyRef = useRef<() => void>(() => {});
  // The last few questions and answers, sent with the next question; cleared by reset().
  const memoryRef = useRef<MessageParam[]>([]);
  // True when the current question was spoken: only spoken questions are answered aloud.
  const spokenRef = useRef(false);
  // Settles the review card: the ticked step indexes, or null when declined.
  const planDecisionRef = useRef<((approved: number[] | null) => void) | null>(null);
  // Bumped by reset(), so a loop waiting on a dismissed card stops quietly.
  const loopRunRef = useRef(0);
  const [creditBalance,     setCreditBalance]    = useState<number | null>(null);
  const [quotaExhausted,    setQuotaExhausted]   = useState(false);
  const [fallbackNotice,    setFallbackNotice]   = useState(false);
  const shownFallbackRef = useRef(false);

  useEffect(() => {
    paymentService.getMyAgentCredits()
      .then(setCreditBalance)
      .catch(() => setCreditBalance(0));
  }, []);

  const recognitionRef     = useRef<any>(null);
  const finalTranscriptRef = useRef("");

  const { history, addAction, clearHistory } = useAgentHistory();

  const SpeechRecognition =
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition;
  const isSupported = typeof SpeechRecognition !== "undefined";

  // ── Richer context builder ───────────────────────────────────────────────────

  const buildContext = async () => {
    const { profile: authProfile } = useAuthStore.getState();
    const role = authProfile?.role;

    const [propertiesResult, jobsResult, quotesResult, pendingProposalsResult] = await Promise.allSettled([
      propertyService.getMyProperties(),
      jobService.getAll(),
      quoteService.getRequests(),
      role === "Homeowner" ? jobService.getPendingProposals() : Promise.resolve([]),
    ]);

    const properties       = propertiesResult.status === "fulfilled"       ? propertiesResult.value       : [];
    const jobs             = jobsResult.status === "fulfilled"             ? jobsResult.value             : [];
    const quotes           = quotesResult.status === "fulfilled"           ? quotesResult.value           : [];
    const pendingProposals = pendingProposalsResult.status === "fulfilled" ? pendingProposalsResult.value : [];

    const now = Date.now();

    // Expiring warranties
    const expiringWarranties = jobs
      .filter((j) => j.warrantyMonths && j.warrantyMonths > 0)
      .map((j) => ({
        job:    j,
        expiry: warrantyExpiryMs(j.date, j.warrantyMonths ?? 0),
      }))
      .filter(({ expiry }) => expiry > now && expiry - now <= NINETY_DAYS)
      .map(({ job, expiry }) => ({
        jobId:         job.id,
        serviceType:   job.serviceType,
        daysRemaining: Math.round((expiry - now) / (24 * 60 * 60 * 1000)),
        expiryDate:    new Date(expiry).toISOString().split("T")[0],
      }));

    // Jobs pending homeowner signature
    const pendingSignatureJobIds = jobs
      .filter((j) => !j.homeownerSigned && !j.isDiy)
      .map((j) => j.id);

    const openQuotes = quotes.filter(
      (q) => q.status === "open" || q.status === "quoted"
    );
    const openQuoteCount = openQuotes.length;

    // Fetch bid counts for each open request (best-effort, batched)
    const openQuoteRequests = await (async () => {
      if (openQuotes.length === 0) return [];
      try {
        const { quoteService } = await import("../services/quote");
        const bidCountMap = await quoteService.getBidCountMap(openQuotes.map((q) => q.id));
        return openQuotes.map((q) => ({
          id:          q.id,
          serviceType: q.serviceType,
          description: q.description,
          urgency:     q.urgency,
          status:      q.status,
          bidCount:    bidCountMap[q.id] ?? 0,
        }));
      } catch {
        return openQuotes.map((q) => ({
          id: q.id, serviceType: q.serviceType,
          description: q.description, urgency: q.urgency,
          status: q.status, bidCount: 0,
        }));
      }
    })();

    // ── Score ──────────────────────────────────────────────────────────────────
    const score     = computeScore(jobs, properties);
    const grade     = getScoreGrade(score);
    const breakdown = computeBreakdown(jobs, properties);
    const events    = getRecentScoreEvents(jobs, properties);

    // Next actions, each with the points it would add (simulated on the real formula)
    const nextActions: string[] = scoreSuggestions(jobs, properties[0] ?? null)
      .map((sg) => `${sg.action} (+${sg.pts} pt${sg.pts === 1 ? "" : "s"})`);

    // ── Value-add recommendations (top 3, first property) ────────────────────
    const topRecommendations = (() => {
      if (properties.length === 0) return [];
      const p = properties[0];
      const profile = {
        yearBuilt:    Number(p.yearBuilt),
        squareFeet:   Number(p.squareFeet),
        propertyType: String(p.propertyType),
        state:        p.state,
        zipCode:      p.zipCode,
      };
      const jobSummaries = jobs.map(jobToSummary);
      return marketService.recommendValueAddingProjects(profile, jobSummaries, 0)
        .slice(0, 3)
        .map((r) => ({
          name:                 r.name,
          estimatedCostDollars: Math.round(r.estimatedCostCents / 100),
          estimatedRoiPercent:  r.estimatedRoiPercent,
          priority:             r.priority,
          rationale:            r.rationale,
        }));
    })();

    return {
      properties: properties.map((p) => ({
        id:                String(p.id),
        address:           p.address,
        city:              p.city,
        state:             p.state,
        zipCode:           p.zipCode,
        propertyType:      p.propertyType,
        yearBuilt:         Number(p.yearBuilt),
        squareFeet:        Number(p.squareFeet),
        verificationLevel: p.verificationLevel,
      })),
      score: {
        score,
        grade,
        breakdown,
        recentEvents: events.slice(0, 5).map((e) => ({ label: e.label, pts: e.pts, category: e.category })),
        nextActions,
      },
      scoreTrend: (() => {
        const history  = loadHistory(properties[0] ? String(properties[0].id) : null);
        const trend    = buildScoreTrend(score, jobs, properties[0] ?? null, history);
        return {
          delta:             trend.delta,
          trend:             trend.trend,
          previousScore:     trend.previousScore,
          milestoneCoaching: trend.milestoneCoaching,
        };
      })(),
      topRecommendations,
      maintenanceForecast: buildMaintenanceForecast(properties, jobs) ?? undefined,
      recentJobs: jobs.slice(0, 15).map((j) => ({
        id:             j.id,
        serviceType:    j.serviceType,
        description:    j.description,
        contractorName: j.contractorName,
        amount:         j.amount,
        status:         j.status,
        date:           j.date,
        warrantyMonths: j.warrantyMonths,
      })),
      expiringWarranties,
      pendingSignatureJobIds,
      openQuoteCount,
      openQuoteRequests,
      pendingProposalCount: pendingProposals.length,
      role: role ?? undefined,
      contractorProfile: await (async () => {
        if (role !== "Contractor") return undefined;
        try {
          const p = await contractorService.getMyProfile();
          if (!p) return undefined;
          return {
            name:          p.name,
            specialties:   p.specialties,
            trustScore:    p.trustScore,
            jobsCompleted: p.jobsCompleted,
            isVerified:    p.isVerified,
          };
        } catch { return undefined; }
      })(),
    };
  };

  // ── Proactive alerts (computed once on mount) ────────────────────────────────

  useEffect(() => {
    buildContext().then((ctx) => {
      const newAlerts: ProactiveAlert[] = [];

      if (ctx.expiringWarranties.length > 0) {
        const first = ctx.expiringWarranties[0];
        newAlerts.push({
          type:        "warranty",
          message:     `${first.serviceType} warranty expires in ${first.daysRemaining} day${first.daysRemaining !== 1 ? "s" : ""}`,
          actionLabel: "View warranties",
          href:        "/warranties",
        });
      }

      if (ctx.pendingSignatureJobIds.length > 0) {
        newAlerts.push({
          type:        "signature",
          message:     `${ctx.pendingSignatureJobIds.length} job${ctx.pendingSignatureJobIds.length !== 1 ? "s" : ""} awaiting your signature`,
          actionLabel: "Go to dashboard",
          href:        "/dashboard",
        });
      }

      if (ctx.openQuoteCount > 0) {
        newAlerts.push({
          type:        "quote",
          message:     `${ctx.openQuoteCount} open quote request${ctx.openQuoteCount !== 1 ? "s" : ""}`,
          actionLabel: "View quotes",
          href:        "/dashboard",
        });
      }

      if (ctx.pendingProposalCount > 0) {
        const n = ctx.pendingProposalCount;
        newAlerts.push({
          type:        "proposal",
          message:     `${n} contractor proposal${n !== 1 ? "s" : ""} awaiting your approval`,
          actionLabel: "Review now",
          href:        "/dashboard",
        });
      }

      if (ctx.maintenanceForecast && ctx.maintenanceForecast.criticalSystems.length > 0) {
        const names = ctx.maintenanceForecast.criticalSystems.slice(0, 2).join(" & ");
        newAlerts.push({
          type:        "maintenance",
          message:     `${names} past expected lifespan — budget $${ctx.maintenanceForecast.totalBudgetLow.toLocaleString()}–$${ctx.maintenanceForecast.totalBudgetHigh.toLocaleString()}`,
          actionLabel: "View forecast",
          href:        "/maintenance",
        });
      }

      setAlerts(newAlerts);
    }).catch((err: unknown) => {
      console.error("[useVoiceAgent] proactive alert build failed — alerts will be empty:", err);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── TTS ───────────────────────────────────────────────────────────────────────

  const speak = useCallback((text: string, after?: () => void) => {
    if (!spokenRef.current) return;
    setState("speaking");
    window.speechSynthesis.cancel();

    const utterance  = new SpeechSynthesisUtterance(text);
    utterance.rate   = 0.95;
    utterance.pitch  = 1.0;

    const voices    = window.speechSynthesis.getVoices();
    const preferred = voices.find(
      (v) =>
        v.lang.startsWith("en") &&
        (v.name.includes("Natural") ||
          v.name.includes("Neural") ||
          v.name.includes("Samantha") ||
          v.name.includes("Google"))
    );
    if (preferred) utterance.voice = preferred;

    utterance.onend   = () => { setState("idle"); after?.(); };
    utterance.onerror = () => setState("idle");

    window.speechSynthesis.speak(utterance);
  }, []);

  // ── Chat endpoint (cheap, unmetered) ─────────────────────────────────────────

  const sendChat = useCallback(async (userMessage: string) => {
    setState("processing");
    setTranscript(userMessage);
    setResponse("");
    setError(null);

    try {
      const context = await buildContext();
      const { principal } = useAuthStore.getState();
      const hmac = await signContext(context);

      const res = await fetchWithAgentSession(`${PROXY_URL}/api/chat`, {
        method:  "POST",
        headers: {
          "Content-Type": "application/json",
          ...(VOICE_API_KEY ? { "x-api-key": VOICE_API_KEY } : {}),
          ...(principal    ? { "x-icp-principal": principal } : {}),
          ...(hmac         ? { "x-context-hmac": hmac }       : {}),
        },
        body: JSON.stringify({ message: userMessage, context }),
      });

      const refusal = await aiRefusalMessage(res);
      if (refusal) throw new Error(refusal);
      if (res.status === 429) {
        setQuotaExhausted(true);
        // Pro and ContractorPro chat is capped too (200 a day), so only Free is offered an upgrade.
        const tier = await paymentService.getMySubscription().then((s) => s.tier).catch(() => "Free");
        throw new Error(
          tier === "Free" || tier === "ContractorFree"
            ? "You've used today's free questions. Pro includes up to 200 a day."
            : "You've reached today's limit for questions. It resets tomorrow.",
        );
      }
      if (!res.ok) throw new Error(`Chat error: HTTP ${res.status}`);

      const reader  = res.body!.getReader();
      const decoder = new TextDecoder();
      let fullText  = "";

      outer: while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const line of decoder.decode(value).split("\n")) {
          if (!line.startsWith("data: ")) continue;
          const payload = line.slice(6);
          if (payload === "[DONE]") break outer;
          let event: { text?: string; error?: string };
          try { event = JSON.parse(payload); } catch { continue; /* skip malformed chunks */ }
          // Outside the parse try, so a stream error reaches the outer catch instead of being skipped.
          if (event.error) throw new Error(event.error);
          if (event.text) { fullText += event.text; setResponse(fullText); }
        }
      }

      speak(fullText);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not reach the HomeGentic assistant. Please try again.";
      setError(msg);
      setState("error");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Plan review (multi-step tasks) ───────────────────────────────────────────

  const reviewPlan = async (input: Record<string, unknown>) => {
    const checked = validatePlan(input);
    if ("error" in checked) return { success: false, error: checked.error };
    const { plan } = checked;
    const approved = await new Promise<number[] | null>((resolve) => {
      planDecisionRef.current = resolve;
      setPendingPlan(plan);
      setResponse("Here's the plan for your review.");
    });
    planDecisionRef.current = null;
    setPendingPlan(null);
    if (!approved || approved.length === 0) {
      addAction({ toolName: "propose_plan", label: TASK_LABELS[plan.task], summary: "Plan declined by user", success: false });
      return { success: false, error: "The user declined the plan. Nothing was saved. Do not retry it unless they ask." };
    }
    setResponse("Saving the steps you approved…");
    const result = await runPlan(plan, approved, (tool, stepInput) => executeTool(tool, stepInput));
    for (const r of result.ran) addAction({ toolName: r.tool, label: toolActionLabel(r.tool), summary: r.summary, success: true });
    for (const f of result.failed) addAction({ toolName: f.tool, label: toolActionLabel(f.tool), summary: f.error, success: false });
    return {
      success: true,
      data: {
        ...result,
        summary: `${result.ran.length} step(s) saved, ${result.failed.length} failed, ${result.skipped.length} left out by the user.`,
      },
    };
  };

  const approvePlan = useCallback((stepIndexes: number[]) => {
    planDecisionRef.current?.(stepIndexes);
  }, []);

  const dismissPlan = useCallback(() => {
    planDecisionRef.current?.(null);
  }, []);

  // ── Approval card (single changes) ──────────────────────────────────────────

  const settleApproval = useCallback((ok: boolean) => {
    const waiting = approvalRef.current;
    if (!waiting) return;
    approvalRef.current = null;
    setPendingApproval(null);
    waiting.settle(ok);
  }, []);

  const requestApproval = (tool: string, input: Record<string, unknown>) =>
    new Promise<boolean>((resolve) => {
      const details = describeApproval(tool, input, homesRef.current);
      approvalRef.current = { details, settle: resolve };
      setPendingApproval({ tool, ...details });
      setResponse(details.tapOnly
        ? "This needs your OK. Check the details, then tap Approve."
        : "This needs your OK. Check the details, then approve it or say yes.");
      speak(spokenApprovalPrompt(details), () => listenForReplyRef.current());
    });

  /** A typed or spoken answer while the card is up. */
  const answerApproval = (text: string) => {
    const waiting = approvalRef.current;
    if (!waiting) return;
    const reply = approvalReply(text);
    if (reply === "no") { settleApproval(false); return; }
    if (reply === "yes" && !waiting.details.tapOnly) { settleApproval(true); return; }
    const msg = reply === "yes"
      ? "For this change, tap Approve on the card, or say no."
      : "Say yes or no, or use the buttons on the card.";
    setResponse(msg);
    speak(msg, () => listenForReplyRef.current());
  };

  const approveAction = useCallback(() => settleApproval(true), [settleApproval]);
  const declineAction = useCallback(() => settleApproval(false), [settleApproval]);

  // ── Agentic loop ─────────────────────────────────────────────────────────────

  const runAgentLoop = useCallback(async (userMessage: string, image?: { base64: string; mimeType: string }) => {
    setState("processing");
    setResponse("");
    setActionLink(null);
    setComparison(null);
    const run = loopRunRef.current;
    const questionId = newQuestionId();

    try {
      const page = pageRef.current;
      const homeId = page ? homeIdFromPath(page.path) : undefined;
      const context = {
        ...(await buildContext()),
        ...(page ? { page: { path: page.path, label: page.label, ...(homeId ? { homeId } : {}) } } : {}),
      };
      homesRef.current = context.properties.map((p) => ({ id: p.id, address: p.address }));

      // Fetch tier once per loop for the rate-limit header.
      // getMySubscription() uses a cached ICP actor, so this is cheap.
      const { principal } = useAuthStore.getState();
      const tier = await paymentService.getMySubscription()
        .then((s) => s.tier)
        .catch(() => "Free");

      const hmac = await signContext(context);

      // If an image is attached, prepend it as an image+text content block (16.6.2)
      const firstMessage: MessageParam = image
        ? buildImageUserMessage(userMessage, image.base64, image.mimeType) as unknown as MessageParam
        : { role: "user", content: userMessage };

      const messages: MessageParam[] = [...memoryRef.current, firstMessage];

      for (let turn = 0; turn < MAX_TURNS; turn++) {
        const res = await fetchWithAgentSession(`${PROXY_URL}/api/agent`, {
          method: "POST",
          headers: {
            "Content-Type":        "application/json",
            ...(VOICE_API_KEY ? { "x-api-key": VOICE_API_KEY } : {}),
            ...(principal    ? { "x-icp-principal": principal } : {}),
            ...(hmac         ? { "x-context-hmac": hmac }       : {}),
            "x-subscription-tier": tier,
          },
          body: JSON.stringify({ messages, context, questionId }),
        });

        const refusal = await aiRefusalMessage(res);
        if (refusal) throw new Error(refusal);
        if (res.status === 429) {
          paymentService.getMyAgentCredits().then(setCreditBalance).catch((e) => console.error("[useVoiceAgent] credit balance refresh failed:", e));
          setQuotaExhausted(true);
          if (!shownFallbackRef.current) {
            shownFallbackRef.current = true;
            setFallbackNotice(true);
          }
          await sendChat(userMessage);
          return;
        }

        if (!res.ok) throw new Error(`Proxy error: HTTP ${res.status}`);
        const data = await res.json();

        if (data.type === "answer") {
          setResponse(data.text);
          speak(data.text);
          if (loopRunRef.current === run) {
            memoryRef.current = [
              ...memoryRef.current,
              { role: "user" as const, content: userMessage.slice(0, MEMORY_CHARS) },
              { role: "assistant" as const, content: String(data.text ?? "").slice(0, MEMORY_CHARS) },
            ].slice(-2 * MEMORY_EXCHANGES);
          }
          return;
        }

        if (data.type === "tool_calls") {
          const labels = (data.toolCalls as { name: ToolName }[])
            .map((tc) => toolActionLabel(tc.name))
            .join(", ");
          setResponse(`Working on it: ${labels}…`);

          messages.push(data.assistantMessage as MessageParam);

          // Sequential, so each side-effecting call gets its own confirmation.
          const toolResults: ToolResultBlock[] = [];
          for (const tc of data.toolCalls as { id: string; name: ToolName; input: Record<string, unknown> }[]) {
            toolResults.push(await (async () => {
                // A multi-step task's writes: one review card instead of a confirm per step.
                if (tc.name === "propose_plan") {
                  return { type: "tool_result" as const, tool_use_id: tc.id, content: JSON.stringify(await reviewPlan(tc.input)) };
                }
                if (toolNeedsConfirmation(tc.name)) {
                  let approved = false;
                  try {
                    approved = confirmOverride
                      ? await confirmOverride(tc.name, tc.input ?? {}, toolActionLabel(tc.name))
                      : await requestApproval(tc.name, tc.input ?? {});
                  } catch { approved = false; }
                  // The user closed the answer while the card was up: stop here.
                  if (loopRunRef.current !== run) approved = false;
                  if (!approved) {
                    addAction({ toolName: tc.name, label: toolActionLabel(tc.name), summary: "Declined by user", success: false });
                    return {
                      type:        "tool_result" as const,
                      tool_use_id: tc.id,
                      content:     JSON.stringify({ success: false, error: "The user declined this action. Do not retry it unless they ask." }),
                    };
                  }
                }
                const result = await executeTool(tc.name, tc.input);
                const link = result.success ? agentLinkFrom(result.data) : null;
                if (link) setActionLink(link);
                if (tc.name === "compare_options" && result.success && result.data?.comparison)
                  setComparison(result.data.comparison as OptionsComparison);

                // If propose_job returned a staged proposal, surface it in the UI
                if (tc.name === "propose_job" && result.success && result.data?.__pendingProposal) {
                  const p = result.data.__pendingProposal as PendingProposal;
                  const dupInfo = result.data.__duplicateInfo as { jobId: string; reason: string } | undefined;
                  setPendingProposal({ ...p, duplicateInfo: dupInfo });
                }

                // Record to audit log (skip read-only classification step)
                if (tc.name !== "classify_home_issue") {
                  addAction({
                    toolName: tc.name,
                    label:    toolActionLabel(tc.name),
                    summary:  result.success
                      ? (result.data?.summary as string ?? tc.name)
                      : (result.error ?? "Failed"),
                    success:  result.success,
                  });
                }

                return {
                  type:        "tool_result" as const,
                  tool_use_id: tc.id,
                  content:     JSON.stringify(result),
                };
            })());
          }

          // The user closed the answer while a plan was waiting: stop here.
          if (loopRunRef.current !== run) return;
          messages.push({ role: "user", content: toolResults });
          continue;
        }

        throw new Error("Unexpected response from agent");
      }

      const fallback = "I ran into trouble completing that. Please try again.";
      setResponse(fallback);
      speak(fallback);
    } catch (e) {
      const msg =
        e instanceof Error
          ? e.message
          : "Could not reach the HomeGentic assistant. Please try again.";
      setError(msg);
      setState("error");
    }
  }, [addAction, sendChat]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Multi-step tasks ─────────────────────────────────────────────────────────

  const ask = useCallback(async (text: string) => {
    const q = text.trim();
    if (!q) return;
    if (approvalRef.current) {
      spokenRef.current = false;
      answerApproval(q);
      return;
    }
    spokenRef.current = false;
    setTranscript(q);
    setError(null);
    await runAgentLoop(q);
  }, [runAgentLoop]);

  const runTask = useCallback(async (kind: TaskKind, home: { id: string; address: string }, said?: string) => {
    spokenRef.current = false;
    setTranscript(said?.trim() || TASK_LABELS[kind]);
    setError(null);
    await runAgentLoop(taskRequest(kind, home, said));
  }, [runAgentLoop]);

  // ── Speech recognition ────────────────────────────────────────────────────────

  const startListening = useCallback(() => {
    if (!isSupported) {
      setError("Voice input is not supported in this browser. Try Chrome.");
      setState("error");
      return;
    }

    // While an approval card is up the mic hears the answer, so the question stays on screen.
    const replying = !!approvalRef.current;
    if (!replying) {
      setTranscript("");
      setResponse("");
    }
    setError(null);
    finalTranscriptRef.current = "";

    const recognition          = new SpeechRecognition();
    recognition.lang            = "en-US";
    recognition.interimResults  = true;
    recognition.maxAlternatives = 1;
    recognition.continuous      = false;

    recognition.onresult = (event: any) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) finalTranscriptRef.current += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (!replying) setTranscript(finalTranscriptRef.current + interim);
    };

    recognition.onend = () => {
      const text = finalTranscriptRef.current.trim();
      spokenRef.current = true;
      if (approvalRef.current) {
        setState("idle");
        if (text) answerApproval(text);
      } else if (text) runAgentLoop(text);
      else setState("idle");
    };

    recognition.onerror = (event: any) => {
      if (event.error === "no-speech") setState("idle");
      else { setError(`Microphone error: ${event.error}`); setState("error"); }
    };

    recognitionRef.current = recognition;
    recognition.start();
    setState("listening");
  }, [isSupported, runAgentLoop]);

  listenForReplyRef.current = () => {
    if (approvalRef.current && isSupported) startListening();
  };

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  const reset = useCallback(() => {
    loopRunRef.current++;
    memoryRef.current = [];
    spokenRef.current = false;
    setActionLink(null);
    setComparison(null);
    planDecisionRef.current?.(null);
    setPendingPlan(null);
    settleApproval(false);
    recognitionRef.current?.abort();
    window.speechSynthesis.cancel();
    setTranscript("");
    setResponse("");
    setError(null);
    setPendingImage(null);
    setPendingProposal(null);
    setFallbackNotice(false);
    finalTranscriptRef.current = "";
    setState("idle");
  }, [settleApproval]);

  // ── Image attachment helpers (16.6.1) ─────────────────────────────────────

  const attachImage = useCallback(async (file: File) => {
    try {
      const base64 = await fileToBase64(file);
      setPendingImage({ base64, mimeType: file.type as SupportedImageMimeType });
    } catch {
      setError("Could not read the selected image. Please try again.");
    }
  }, []);

  const clearImage = useCallback(() => setPendingImage(null), []);

  /** Sends a text message together with the currently attached image. */
  const sendImageToAgent = useCallback((userText: string) => {
    if (!pendingImage) return;
    setPendingImage(null);
    runAgentLoop(userText, pendingImage);
  }, [pendingImage, runAgentLoop]);

  // ── Proposal confirmation ──────────────────────────────────────────────────

  const confirmProposal = useCallback(async () => {
    if (!pendingProposal) return;
    // The proposal was already created by the propose_job tool execution —
    // it's sitting in PendingHomeownerApproval status. Just clear the card and
    // confirm to the contractor that it's been sent.
    setPendingProposal(null);
    setResponse("Done — proposal sent to the homeowner. They'll review and approve it shortly.");
  }, [pendingProposal]);

  const dismissProposal = useCallback(() => {
    setPendingProposal(null);
    setResponse("No problem — proposal discarded.");
  }, []);

  const buyCredits = useCallback(async (packSize: 25 | 100) => {
    await paymentService.startCreditPackCheckout(packSize);
  }, []);

  return {
    state, transcript, response, error, isSupported,
    alerts, history, clearHistory, pendingImage,
    pendingProposal, pendingPlan, pendingApproval, approveAction, declineAction, creditBalance, quotaExhausted, fallbackNotice,
    startListening, stopListening, reset, sendChat, ask, actionLink, comparison,
    attachImage, clearImage, sendImageToAgent,
    confirmProposal, dismissProposal, approvePlan, dismissPlan, runTask, buyCredits,
  };
}
