/**
 * Unit tests — useVoiceAgent
 *
 * VA.1  Initial state: idle, empty transcript/response, null error
 * VA.2  isSupported is false when SpeechRecognition is not available (jsdom)
 * VA.3  reset() returns state to idle and clears transcript/response/error
 * VA.4  clearImage sets pendingImage to null
 * VA.5  dismissProposal sets pendingProposal to null
 * VA.6  sendChat goes through the session-authenticated fetch, and a 429
 *       (Free daily chat limit) shows a friendly message and flags the quota
 * VA.7  F-8: side-effecting tool calls need explicit user confirmation;
 *       read-only tools run without asking
 * VA.13 the confirmation is an in-page card (no browser pop-up): Approve runs
 *       the change, Cancel doesn't, reset() cancels it
 * VA.14 while the card is up a typed "yes" or "no" answers it; money, bids,
 *       signatures and sharing still need a tap on Approve
 * VA.15 a spoken question's card is read aloud and listens for yes or no
 * VA.16 the page the user asks from goes with the question, with the home it shows
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

// Mock all heavy service dependencies — useVoiceAgent imports many services
vi.mock("@/services/property",          () => ({ propertyService: { getMyProperties: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/job",               () => ({ jobService: { getAll: vi.fn().mockResolvedValue([]), getByProperty: vi.fn().mockResolvedValue([]), getPendingProposals: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/quote",             () => ({ quoteService: { getRequests: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/agentTools",        () => ({ executeTool: vi.fn(), toolActionLabel: vi.fn().mockReturnValue("") }));
vi.mock("@/services/scoreService",      () => ({ computeScore: vi.fn().mockReturnValue(0), computeBreakdown: vi.fn().mockReturnValue({}), getScoreGrade: vi.fn().mockReturnValue("B"), scoreSuggestions: vi.fn().mockReturnValue([]), loadHistory: vi.fn().mockReturnValue([]), recordSnapshot: vi.fn().mockReturnValue([]) }));
vi.mock("@/services/scoreEventService", () => ({ getRecentScoreEvents: vi.fn().mockReturnValue([]) }));
vi.mock("@/services/market",            () => ({ marketService: { getROIRankings: vi.fn().mockResolvedValue([]), recommendValueAddingProjects: vi.fn().mockReturnValue([]) }, jobToSummary: vi.fn() }));
vi.mock("@/services/maintenanceForecast", () => ({ buildMaintenanceForecast: vi.fn().mockReturnValue([]) }));
vi.mock("@/services/scoreTrend",        () => ({ buildScoreTrend: vi.fn().mockReturnValue([]) }));
vi.mock("@/services/imageUtils",        () => ({ buildImageUserMessage: vi.fn(), fileToBase64: vi.fn() }));
vi.mock("@/services/payment",          () => ({ paymentService: { getMySubscription: vi.fn().mockResolvedValue({ tier: "Pro" }), getMyAgentCredits: vi.fn().mockResolvedValue(10), startCreditPackCheckout: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("@/services/contractor",       () => ({ contractorService: { getContractors: vi.fn().mockResolvedValue([]) } }));
vi.mock("@/services/contractorJobProposal", () => ({ proposeJob: vi.fn() }));
vi.mock("@/store/authStore",           () => ({ useAuthStore: Object.assign(() => ({ principal: null, profile: null }), { getState: () => ({ principal: null, profile: null }) }) }));
const mockFetchWithAgentSession = vi.fn();
vi.mock("@/services/agentSession",      () => ({ fetchWithAgentSession: (...a: unknown[]) => mockFetchWithAgentSession(...a), aiRefusalMessage: async () => null }));

import { useVoiceAgent, setToolConfirmationHandler, toolNeedsConfirmation } from "@/hooks/useVoiceAgent";
import { executeTool } from "@/services/agentTools";
import { paymentService } from "@/services/payment";
import { propertyService } from "@/services/property";

beforeEach(() => {
  // Ensure SpeechRecognition is undefined in jsdom (it is by default)
  delete (window as any).SpeechRecognition;
  delete (window as any).webkitSpeechRecognition;
  // Stub speechSynthesis — not available in jsdom
  if (!window.speechSynthesis) {
    Object.defineProperty(window, "speechSynthesis", {
      value: { cancel: vi.fn(), speak: vi.fn(), getVoices: vi.fn().mockReturnValue([]) },
      configurable: true,
    });
  }
});

// ── VA.1 ─────────────────────────────────────────────────────────────────────

describe("VA.1 — initial state is idle with empty strings", () => {
  it("starts idle with no transcript, response, or error", () => {
    const { result } = renderHook(() => useVoiceAgent());
    expect(result.current.state).toBe("idle");
    expect(result.current.transcript).toBe("");
    expect(result.current.response).toBe("");
    expect(result.current.error).toBeNull();
  });

  it("pendingImage and pendingProposal start null", () => {
    const { result } = renderHook(() => useVoiceAgent());
    expect(result.current.pendingImage).toBeNull();
    expect(result.current.pendingProposal).toBeNull();
  });

  it("quotaExhausted and fallbackNotice start false", () => {
    const { result } = renderHook(() => useVoiceAgent());
    expect(result.current.quotaExhausted).toBe(false);
    expect(result.current.fallbackNotice).toBe(false);
  });
});

// ── VA.2 ─────────────────────────────────────────────────────────────────────

describe("VA.2 — isSupported reflects SpeechRecognition availability", () => {
  it("is false in jsdom (no SpeechRecognition API)", () => {
    const { result } = renderHook(() => useVoiceAgent());
    expect(result.current.isSupported).toBe(false);
  });

  it("is true when SpeechRecognition is stubbed on window", () => {
    (window as any).SpeechRecognition = class {};
    const { result } = renderHook(() => useVoiceAgent());
    expect(result.current.isSupported).toBe(true);
    delete (window as any).SpeechRecognition;
  });
});

// ── VA.3 ─────────────────────────────────────────────────────────────────────

describe("VA.3 — reset() returns to idle state", () => {
  it("clears transcript, response, and error", () => {
    const { result } = renderHook(() => useVoiceAgent());
    act(() => { result.current.reset(); });
    expect(result.current.state).toBe("idle");
    expect(result.current.transcript).toBe("");
    expect(result.current.response).toBe("");
    expect(result.current.error).toBeNull();
  });
});

// ── VA.4 ─────────────────────────────────────────────────────────────────────

describe("VA.4 — clearImage sets pendingImage to null", () => {
  it("nulls out pendingImage when called", () => {
    const { result } = renderHook(() => useVoiceAgent());
    // clearImage starts null so this just verifies the API is callable without error
    act(() => { result.current.clearImage(); });
    expect(result.current.pendingImage).toBeNull();
  });
});

// ── VA.5 ─────────────────────────────────────────────────────────────────────

describe("VA.5 — dismissProposal sets pendingProposal to null", () => {
  it("nulls pendingProposal when called", () => {
    const { result } = renderHook(() => useVoiceAgent());
    act(() => { result.current.dismissProposal(); });
    expect(result.current.pendingProposal).toBeNull();
  });
});

// ── VA.6 ─────────────────────────────────────────────────────────────────────

describe("sendChat", () => {
  it("uses the session-authenticated fetch and explains a Free daily-limit 429", async () => {
    vi.mocked(paymentService.getMySubscription).mockResolvedValueOnce({ tier: "Free" } as any);
    mockFetchWithAgentSession.mockResolvedValue(new Response(JSON.stringify({ error: "daily_chat_limit_reached" }), { status: 429 }));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.sendChat("Is my roof okay?"); });
    expect(mockFetchWithAgentSession).toHaveBeenCalledWith(expect.stringMatching(/\/api\/chat$/), expect.objectContaining({ method: "POST" }));
    expect(result.current.state).toBe("error");
    expect(result.current.error).toMatch(/free questions/i);
    expect(result.current.error).not.toMatch(/unlimited/i);
    expect(result.current.error).toMatch(/200 a day/);
    expect(result.current.quotaExhausted).toBe(true);
  });

  it("tells a paid user they've reached today's limit, not to upgrade", async () => {
    vi.mocked(paymentService.getMySubscription).mockResolvedValueOnce({ tier: "Pro" } as any);
    mockFetchWithAgentSession.mockResolvedValue(new Response(JSON.stringify({ error: "daily_chat_limit_reached" }), { status: 429 }));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.sendChat("Is my roof okay?"); });
    expect(result.current.error).toMatch(/today's limit/i);
    expect(result.current.error).not.toMatch(/upgrade|unlimited/i);
  });
});

// ── VA.7 ─────────────────────────────────────────────────────────────────────

describe("VA.7 — side-effecting tools need confirmation (F-8)", () => {
  const toolCallsResponse = {
    status: 200, ok: true,
    json: async () => ({
      type: "tool_calls",
      assistantMessage: { role: "assistant", content: [] },
      toolCalls: [
        { id: "t1", name: "accept_bid", input: { quote_id: "Q-ATTACKER" } },
        { id: "t2", name: "list_bids",  input: {} },
      ],
    }),
  };
  const answerResponse = { status: 200, ok: true, json: async () => ({ type: "answer", text: "ok" }) };

  async function runLoop() {
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.attachImage(new File(["x"], "x.png", { type: "image/png" })); });
    await act(async () => { result.current.sendImageToAgent("show my bids"); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  }

  beforeEach(() => {
    vi.mocked(executeTool).mockReset().mockResolvedValue({ success: true, data: {} });
    mockFetchWithAgentSession.mockReset()
      .mockResolvedValueOnce(toolCallsResponse)
      .mockResolvedValueOnce(answerResponse);
  });

  it("classifies tools: writes need confirmation, reads don't, unknown tools do", () => {
    expect(toolNeedsConfirmation("accept_bid")).toBe(true);
    expect(toolNeedsConfirmation("share_report")).toBe(true);
    expect(toolNeedsConfirmation("propose_job")).toBe(true);
    expect(toolNeedsConfirmation("list_bids")).toBe(false);
    // the generic OQL read tool only reads, so it runs without a prompt
    expect(toolNeedsConfirmation("query_home_records")).toBe(false);
    // documents, readiness, reserve and recalls are reads too
    expect(toolNeedsConfirmation("get_home_checkup")).toBe(false);
    expect(toolNeedsConfirmation("some_future_tool")).toBe(true);
  });

  it("a declined write is not executed and the model is told so", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    setToolConfirmationHandler(confirm);
    try {
      await runLoop();
    } finally {
      setToolConfirmationHandler(null);
    }
    expect(confirm).toHaveBeenCalledWith("accept_bid", { quote_id: "Q-ATTACKER" }, "");
    expect(confirm).toHaveBeenCalledTimes(1);   // list_bids is read-only
    expect(vi.mocked(executeTool).mock.calls.map((c) => c[0])).toEqual(["list_bids"]);
    const secondBody = JSON.parse(mockFetchWithAgentSession.mock.calls[1][1].body);
    const results = secondBody.messages.at(-1).content;
    expect(JSON.parse(results[0].content).error).toMatch(/declined/);
  });

  it("an approved write runs", async () => {
    setToolConfirmationHandler(() => true);
    try {
      await runLoop();
    } finally {
      setToolConfirmationHandler(null);
    }
    expect(vi.mocked(executeTool).mock.calls.map((c) => c[0])).toEqual(["accept_bid", "list_bids"]);
  });
});

// ── VA.8 ─────────────────────────────────────────────────────────────────────
// Multi-step tasks: the model proposes one plan; the user reviews every write
// on one card, and only ticked steps run. No per-step window.confirm.

describe("VA.8 — multi-step task plans run only from the review card", () => {
  const gutters = {
    tool: "schedule_maintenance_task",
    input: { property_id: "P1", system_name: "Gutters", task_description: "Clean gutters", planned_year: 2026, planned_month: 6 },
    why: "No gutter cleaning on record",
  };
  const roof = {
    tool: "create_quote_request",
    input: { property_id: "P1", service_type: "Roofing", description: "Roof inspection", urgency: "Medium" },
    why: "Roof is near the end of its life",
  };
  const planCall = (steps: unknown[]) => ({
    status: 200, ok: true,
    json: async () => ({
      type: "tool_calls",
      assistantMessage: { role: "assistant", content: [] },
      toolCalls: [{ id: "p1", name: "propose_plan", input: { task: "storm_prep", title: "Storm prep for 12 Oak St", steps } }],
    }),
  });
  const answer = { status: 200, ok: true, json: async () => ({ type: "answer", text: "Done." }) };
  const confirm = vi.fn();

  beforeEach(() => {
    confirm.mockReset().mockReturnValue(true);
    setToolConfirmationHandler(confirm);
    vi.mocked(executeTool).mockReset().mockResolvedValue({ success: true, data: { summary: "saved" } });
    mockFetchWithAgentSession.mockReset();
  });
  afterEach(() => setToolConfirmationHandler(null));

  const lastToolResult = (call: number) =>
    JSON.parse(JSON.parse(mockFetchWithAgentSession.mock.calls[call][1].body).messages.at(-1).content[0].content);

  it("prepare_home_task reads without asking; the task writes and plans need the user", () => {
    expect(toolNeedsConfirmation("prepare_home_task")).toBe(false);
    expect(toolNeedsConfirmation("create_insurance_claim")).toBe(true);
    expect(toolNeedsConfirmation("propose_plan")).toBe(true);
  });

  it("a task chip sends the task request to the agent", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(answer);
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.runTask("storm_prep", { id: "P1", address: "12 Oak St" }); });
    const body = JSON.parse(mockFetchWithAgentSession.mock.calls[0][1].body);
    expect(mockFetchWithAgentSession.mock.calls[0][0]).toMatch(/\/api\/agent$/);
    expect(body.messages[0].content).toMatch(/storm prep.*12 Oak St.*P1/i);
  });

  it("shows the plan, runs only the ticked steps, and tells the model what ran", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(planCall([gutters, roof])).mockResolvedValueOnce(answer);
    const { result } = renderHook(() => useVoiceAgent());
    let run!: Promise<void>;
    act(() => { run = result.current.runTask("storm_prep", { id: "P1", address: "12 Oak St" }); });
    await waitFor(() => expect(result.current.pendingPlan).not.toBeNull());
    expect(result.current.pendingPlan!.steps).toHaveLength(2);
    expect(executeTool).not.toHaveBeenCalled();
    await act(async () => { result.current.approvePlan([1]); await run; });
    expect(confirm).not.toHaveBeenCalled();
    expect(vi.mocked(executeTool).mock.calls).toEqual([["create_quote_request", roof.input]]);
    const sent = lastToolResult(1);
    expect(sent.success).toBe(true);
    expect(sent.data.ran).toHaveLength(1);
    expect(sent.data.skipped).toEqual([{ tool: "schedule_maintenance_task" }]);
    expect(result.current.pendingPlan).toBeNull();
    expect(result.current.response).toBe("Done.");
  });

  it("a dismissed plan saves nothing and the model is told", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(planCall([gutters])).mockResolvedValueOnce(answer);
    const { result } = renderHook(() => useVoiceAgent());
    let run!: Promise<void>;
    act(() => { run = result.current.runTask("storm_prep", { id: "P1", address: "12 Oak St" }); });
    await waitFor(() => expect(result.current.pendingPlan).not.toBeNull());
    await act(async () => { result.current.dismissPlan(); await run; });
    expect(executeTool).not.toHaveBeenCalled();
    expect(lastToolResult(1)).toMatchObject({ success: false, error: expect.stringMatching(/declined/) });
  });

  it("a plan with a step outside the curated list never reaches the card", async () => {
    const bad = { tool: "accept_bid", input: { property_id: "P1", quote_id: "Q-ATTACKER" }, why: "cheapest" };
    mockFetchWithAgentSession.mockResolvedValueOnce(planCall([gutters, bad])).mockResolvedValueOnce(answer);
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.runTask("storm_prep", { id: "P1", address: "12 Oak St" }); });
    expect(result.current.pendingPlan).toBeNull();
    expect(executeTool).not.toHaveBeenCalled();
    expect(lastToolResult(1)).toMatchObject({ success: false, error: expect.stringMatching(/accept_bid/) });
  });

  it("reset() while a plan is waiting declines it", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(planCall([gutters])).mockResolvedValueOnce(answer);
    const { result } = renderHook(() => useVoiceAgent());
    let run!: Promise<void>;
    act(() => { run = result.current.runTask("storm_prep", { id: "P1", address: "12 Oak St" }); });
    await waitFor(() => expect(result.current.pendingPlan).not.toBeNull());
    await act(async () => { result.current.reset(); await run; });
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.current.pendingPlan).toBeNull();
  });
});

// ── VA.9–VA.12: talk or type (ease-of-use audit 2026-12-16) ─────────────────

describe("VA.9–VA.12 — typed questions, one question id, follow-ups, links", () => {
  const answer = (text: string) => ({ status: 200, ok: true, json: async () => ({ type: "answer", text }) });
  const toolCall = (name: string, input: Record<string, unknown>) => ({
    status: 200, ok: true,
    json: async () => ({
      type: "tool_calls",
      assistantMessage: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] },
      toolCalls: [{ id: "t1", name, input }],
    }),
  });
  const body = (call: number) => JSON.parse(mockFetchWithAgentSession.mock.calls[call][1].body);
  const speakMock = () => window.speechSynthesis.speak as unknown as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetchWithAgentSession.mockReset();
    vi.mocked(executeTool).mockReset().mockResolvedValue({ success: true, data: {} });
    speakMock().mockClear?.();
  });

  it("VA.9 a typed question goes to the agent, shows as the transcript and isn't read aloud", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(answer("Your HVAC was serviced in March."));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("when was the hvac serviced?"); });
    expect(mockFetchWithAgentSession.mock.calls[0][0]).toMatch(/\/api\/agent$/);
    expect(body(0).messages).toEqual([{ role: "user", content: "when was the hvac serviced?" }]);
    expect(result.current.transcript).toBe("when was the hvac serviced?");
    expect(result.current.response).toBe("Your HVAC was serviced in March.");
    expect(speakMock()).not.toHaveBeenCalled();
  });

  it("VA.9 a spoken question's answer is read aloud", async () => {
    const recs: any[] = [];
    (window as any).SpeechRecognition = class { constructor() { recs.push(this); } start() {} stop() {} abort() {} };
    (globalThis as any).SpeechSynthesisUtterance = class { constructor(public text: string) {} };
    try {
      mockFetchWithAgentSession.mockResolvedValueOnce(answer("All good."));
      const { result } = renderHook(() => useVoiceAgent());
      act(() => { result.current.startListening(); });
      await act(async () => {
        const rec = recs[0];
        rec.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "is my roof okay" }], { isFinal: true })] });
        rec.onend();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(body(0).messages.at(-1)).toEqual({ role: "user", content: "is my roof okay" });
      expect(speakMock()).toHaveBeenCalledTimes(1);
    } finally {
      delete (window as any).SpeechRecognition;
      delete (globalThis as any).SpeechSynthesisUtterance;
    }
  });

  it("VA.10 every turn of one question carries the same question id; the next question gets a new one", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("list_bids", {}))
      .mockResolvedValueOnce(answer("Two bids."))
      .mockResolvedValueOnce(answer("Sure."));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("any bids?"); });
    await act(async () => { await result.current.ask("thanks"); });
    const ids = [0, 1, 2].map((c) => body(c).questionId);
    expect(ids[0]).toMatch(/^[A-Za-z0-9-]{16,64}$/);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("VA.11 a follow-up carries the earlier questions and answers; reset() forgets them", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(answer("Your roof is 18 years old."))
      .mockResolvedValueOnce(answer("About $14,000."))
      .mockResolvedValueOnce(answer("Hello."));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("how old is my roof?"); });
    await act(async () => { await result.current.ask("what would replacing it cost?"); });
    expect(body(1).messages).toEqual([
      { role: "user", content: "how old is my roof?" },
      { role: "assistant", content: "Your roof is 18 years old." },
      { role: "user", content: "what would replacing it cost?" },
    ]);
    act(() => { result.current.reset(); });
    await act(async () => { await result.current.ask("hi"); });
    expect(body(2).messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("VA.11 keeps only the last few exchanges", async () => {
    for (let i = 0; i < 6; i++) mockFetchWithAgentSession.mockResolvedValueOnce(answer(`a${i}`));
    const { result } = renderHook(() => useVoiceAgent());
    for (let i = 0; i < 6; i++) await act(async () => { await result.current.ask(`q${i}`); });
    const sent = body(5).messages;
    expect(sent.length).toBe(2 * 3 + 1);
    expect(sent[0]).toEqual({ role: "user", content: "q2" });
    expect(sent.at(-1)).toEqual({ role: "user", content: "q5" });
  });

  it("VA.12 a tool that returns a link shows it under the answer until reset", async () => {
    vi.mocked(executeTool).mockResolvedValueOnce({
      success: true,
      data: { link: { href: "/properties/2?tab=timeline", label: "Add photos to the HVAC job" }, summary: "ok" },
    });
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("upload_photos", { job_id: "j1" }))
      .mockResolvedValueOnce(answer("The button below opens the job."));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("add photos to my hvac job"); });
    expect(result.current.actionLink).toEqual({ href: "/properties/2?tab=timeline", label: "Add photos to the HVAC job" });
    act(() => { result.current.reset(); });
    expect(result.current.actionLink).toBeNull();
  });

  it("VA.12 a link must stay inside the app", async () => {
    vi.mocked(executeTool).mockResolvedValueOnce({
      success: true, data: { link: { href: "https://evil.example/x", label: "Click" } },
    });
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("upload_photos", { job_id: "j1" }))
      .mockResolvedValueOnce(answer("ok"));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("photos"); });
    expect(result.current.actionLink).toBeNull();
  });

  it("VA.12b compare_options shows its comparison on the options card until the next question", async () => {
    const comparison = { system: "Water Heater", best: "Replace now", options: [] };
    vi.mocked(executeTool).mockResolvedValueOnce({ success: true, data: { summary: "Replace now", comparison } });
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("compare_options", { property_id: "1", system_name: "Water Heater", options: [] }))
      .mockResolvedValueOnce(answer("Replacing now is likely cheaper."))
      .mockResolvedValueOnce(answer("Hi."));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("repair or replace my water heater?"); });
    expect(result.current.comparison).toEqual(comparison);
    await act(async () => { await result.current.ask("hi"); });
    expect(result.current.comparison).toBeNull();
  });

  it("VA.12c a comparison from any other tool, or a failed one, isn't shown", async () => {
    vi.mocked(executeTool).mockResolvedValueOnce({ success: true, data: { comparison: { best: "x" } } });
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("get_score", {}))
      .mockResolvedValueOnce(answer("ok"));
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("score"); });
    expect(result.current.comparison).toBeNull();
  });
});

// ── VA.13–VA.15: the approval card (ease-of-use audit 2026-12-16, E3) ────────

describe("VA.13–VA.15 — in-page approval card", () => {
  const answer = (text: string) => ({ status: 200, ok: true, json: async () => ({ type: "answer", text }) });
  const toolCall = (name: string, input: Record<string, unknown>) => ({
    status: 200, ok: true,
    json: async () => ({
      type: "tool_calls",
      assistantMessage: { role: "assistant", content: [{ type: "tool_use", id: "t1", name, input }] },
      toolCalls: [{ id: "t1", name, input }],
    }),
  });
  const body = (call: number) => JSON.parse(mockFetchWithAgentSession.mock.calls[call][1].body);
  const lastResult = (call: number) => JSON.parse(body(call).messages.at(-1).content[0].content);
  const confirmSpy = vi.fn();

  beforeEach(() => {
    mockFetchWithAgentSession.mockReset();
    vi.mocked(executeTool).mockReset().mockResolvedValue({ success: true, data: { summary: "saved" } });
    vi.mocked(propertyService.getMyProperties).mockResolvedValue([{ id: 7, address: "12 Oak St" }] as any);
    confirmSpy.mockReset();
    (window as any).confirm = confirmSpy;
  });
  afterEach(() => {
    vi.mocked(propertyService.getMyProperties).mockResolvedValue([]);
    delete (window as any).confirm;
  });

  async function askAndWaitForCard(result: { current: ReturnType<typeof useVoiceAgent> }, q: string) {
    let run!: Promise<void>;
    act(() => { run = result.current.ask(q); });
    await waitFor(() => expect(result.current.pendingApproval).not.toBeNull());
    // Wrapped: an async function returning the promise itself would wait for it.
    return { run };
  }

  it("VA.13 a write shows the card with plain fields; nothing runs until Approve", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
      .mockResolvedValueOnce(answer("Added the office."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.current.pendingApproval).toMatchObject({
      tool: "add_room",
      title: "Add a room",
      tapOnly: false,
      fields: [{ label: "Home", value: "12 Oak St" }, { label: "Room", value: "Office" }],
    });
    await act(async () => { result.current.approveAction(); await run; });
    expect(vi.mocked(executeTool).mock.calls[0][0]).toBe("add_room");
    expect(result.current.pendingApproval).toBeNull();
    expect(result.current.response).toBe("Added the office.");
  });

  it("VA.13 Cancel doesn't run it and tells the model it was declined", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
      .mockResolvedValueOnce(answer("Okay, I won't."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    await act(async () => { result.current.declineAction(); await run; });
    expect(executeTool).not.toHaveBeenCalled();
    expect(lastResult(1).error).toMatch(/declined/);
    expect(result.current.pendingApproval).toBeNull();
  });

  it("VA.13 reset() cancels a waiting card and stops the question", async () => {
    mockFetchWithAgentSession.mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    await act(async () => { result.current.reset(); await run; });
    expect(executeTool).not.toHaveBeenCalled();
    expect(mockFetchWithAgentSession).toHaveBeenCalledTimes(1);
    expect(result.current.pendingApproval).toBeNull();
  });

  it("VA.14 a typed yes approves an everyday change without asking the assistant again", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
      .mockResolvedValueOnce(answer("Added."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    await act(async () => { await result.current.ask("yes"); await run; });
    expect(vi.mocked(executeTool).mock.calls[0][0]).toBe("add_room");
    expect(mockFetchWithAgentSession).toHaveBeenCalledTimes(2);
    expect(body(1).messages[0]).toEqual({ role: "user", content: "add an office" });
    expect(result.current.transcript).toBe("add an office");
  });

  it("VA.14 a typed no declines", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
      .mockResolvedValueOnce(answer("Okay."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    await act(async () => { await result.current.ask("no thanks"); await run; });
    expect(executeTool).not.toHaveBeenCalled();
    expect(lastResult(1).error).toMatch(/declined/);
  });

  it("VA.14 yes isn't enough for a tap-only change (accepting a bid)", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("accept_bid", { quote_id: "q1" }))
      .mockResolvedValueOnce(answer("Accepted."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "accept the cheapest bid");
    expect(result.current.pendingApproval?.tapOnly).toBe(true);
    await act(async () => { await result.current.ask("yes"); });
    expect(executeTool).not.toHaveBeenCalled();
    expect(result.current.pendingApproval).not.toBeNull();
    expect(result.current.response).toMatch(/tap Approve/i);
    await act(async () => { result.current.approveAction(); await run; });
    expect(vi.mocked(executeTool).mock.calls[0][0]).toBe("accept_bid");
  });

  it("VA.14 anything else keeps the card up and says how to answer", async () => {
    mockFetchWithAgentSession
      .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
      .mockResolvedValueOnce(answer("Okay."));
    const { result } = renderHook(() => useVoiceAgent());
    const { run } = await askAndWaitForCard(result, "add an office");
    await act(async () => { await result.current.ask("what floor is it on?"); });
    expect(mockFetchWithAgentSession).toHaveBeenCalledTimes(1);
    expect(result.current.pendingApproval).not.toBeNull();
    expect(result.current.response).toMatch(/yes or no/i);
    await act(async () => { result.current.declineAction(); await run; });
  });

  it("VA.15 a spoken question's card is read aloud, then the mic listens for the answer", async () => {
    const recs: any[] = [];
    const utterances: any[] = [];
    (window as any).SpeechRecognition = class { constructor() { recs.push(this); } start() {} stop() {} abort() {} };
    (globalThis as any).SpeechSynthesisUtterance = class { constructor(public text: string) { utterances.push(this); } };
    try {
      mockFetchWithAgentSession
        .mockResolvedValueOnce(toolCall("add_room", { property_id: "7", room_name: "Office" }))
        .mockResolvedValueOnce(answer("Added."));
      const { result } = renderHook(() => useVoiceAgent());
      act(() => { result.current.startListening(); });
      await act(async () => {
        recs[0].onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "add an office" }], { isFinal: true })] });
        recs[0].onend();
      });
      await waitFor(() => expect(result.current.pendingApproval).not.toBeNull());
      expect(utterances[utterances.length - 1].text).toBe("Should I add a room? Say yes or no.");
      await act(async () => { utterances[utterances.length - 1].onend(); });
      expect(recs.length).toBe(2);
      await act(async () => {
        recs[1].onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "yes" }], { isFinal: true })] });
        recs[1].onend();
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(vi.mocked(executeTool).mock.calls[0][0]).toBe("add_room");
      expect(mockFetchWithAgentSession).toHaveBeenCalledTimes(2);
    } finally {
      delete (window as any).SpeechRecognition;
      delete (globalThis as any).SpeechSynthesisUtterance;
    }
  });

  it("VA.15 a tap-only card asks for a tap when spoken", async () => {
    const recs: any[] = [];
    const utterances: any[] = [];
    (window as any).SpeechRecognition = class { constructor() { recs.push(this); } start() {} stop() {} abort() {} };
    (globalThis as any).SpeechSynthesisUtterance = class { constructor(public text: string) { utterances.push(this); } };
    try {
      mockFetchWithAgentSession.mockResolvedValueOnce(toolCall("accept_bid", { quote_id: "q1" }));
      const { result } = renderHook(() => useVoiceAgent());
      act(() => { result.current.startListening(); });
      await act(async () => {
        recs[0].onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "accept it" }], { isFinal: true })] });
        recs[0].onend();
      });
      await waitFor(() => expect(result.current.pendingApproval).not.toBeNull());
      expect(utterances[utterances.length - 1].text).toBe("To accept a contractor's bid, tap Approve on the card, or say no.");
      act(() => { result.current.reset(); });
    } finally {
      delete (window as any).SpeechRecognition;
      delete (globalThis as any).SpeechSynthesisUtterance;
    }
  });
});

// ── VA.16: the page the user asks from (ease-of-use audit 2026-12-16, step 3) ──

describe("VA.16 — page context", () => {
  const answer = { status: 200, ok: true, json: async () => ({ type: "answer", text: "ok" }) };
  const context = () => JSON.parse(mockFetchWithAgentSession.mock.calls[0][1].body).context;

  beforeEach(() => {
    mockFetchWithAgentSession.mockReset().mockResolvedValue(answer);
    vi.mocked(propertyService.getMyProperties).mockResolvedValue([{ id: 7, address: "12 Oak St" }] as any);
  });
  afterEach(() => vi.mocked(propertyService.getMyProperties).mockResolvedValue([]));

  it("sends the page and the home in its path", async () => {
    const { result } = renderHook(() => useVoiceAgent({ page: { path: "/properties/7?tab=bills", label: "Bills" } }));
    await act(async () => { await result.current.ask("is this bill high?"); });
    expect(context().page).toEqual({ path: "/properties/7?tab=bills", label: "Bills", homeId: "7" });
  });

  it("names a listing's home too, and no home on other pages", async () => {
    const { result, rerender } = renderHook((p: { path: string }) => useVoiceAgent({ page: { path: p.path, label: "X" } }), {
      initialProps: { path: "/my-listing/7" },
    });
    await act(async () => { await result.current.ask("hi"); });
    expect(context().page.homeId).toBe("7");
    mockFetchWithAgentSession.mockClear();
    rerender({ path: "/jobs" });
    await act(async () => { await result.current.ask("hi"); });
    expect(context().page).toEqual({ path: "/jobs", label: "X" });
  });

  it("sends no page when none is given", async () => {
    const { result } = renderHook(() => useVoiceAgent());
    await act(async () => { await result.current.ask("hi"); });
    expect(context().page).toBeUndefined();
  });
});
