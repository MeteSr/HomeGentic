/**
 * Ease-of-use step 5: the phone's assistant asks before every change, on an
 * approval card in the sheet, the same card the website shows.
 *
 * UA.1 the question goes to the Worker marked as coming from the phone
 * UA.2 a lookup runs without a card
 * UA.3 a change waits on the card; Approve runs it and the answer follows
 * UA.4 Cancel sends "declined" and runs nothing
 * UA.5 a typed or spoken yes approves an everyday change, never a tap-only one; no cancels
 * UA.6 a link a tool returns shows with the answer
 * UA.7 an answer to a spoken question is read aloud; a typed one isn't
 */
import { act, renderHook, waitFor } from "@testing-library/react-native";

const mockCallAgent = jest.fn();
const mockRun = jest.fn();
const mockSpeak = jest.fn();
jest.mock("../../services/agentSession", () => ({ getAgentSessionToken: jest.fn().mockResolvedValue("tok") }));
jest.mock("../../services/agentService", () => ({
  buildAgentMessage: (t: string) => ({ role: "user", content: t }),
  callAgent: (...a: unknown[]) => mockCallAgent(...a),
  newQuestionId: () => "q1",
}));
jest.mock("../../services/assistantTools", () => ({ runAssistantTool: (n: string, i: unknown) => mockRun(n, i) }));
jest.mock("expo-speech", () => ({ speak: (...a: unknown[]) => mockSpeak(...a), stop: jest.fn() }));

import { useAssistant } from "../../hooks/useAssistant";

const context = {
  properties: [
    {
      id: "P1",
      address: "12 Oak St",
      city: "Orlando",
      state: "FL",
      zipCode: "32801",
      propertyType: "SingleFamily",
      yearBuilt: 1990,
      squareFeet: 1500,
      verificationLevel: "Basic",
    },
  ],
  recentJobs: [],
  expiringWarranties: [],
  pendingSignatureJobIds: [],
  openQuoteCount: 0,
};
const buildContext = () => Promise.resolve(context);
const toolCall = (name: string, input: Record<string, unknown>) => ({
  type: "tool_calls",
  toolCalls: [{ id: "t1", name, input }],
  assistantMessage: { role: "assistant", content: [] },
});
const lastToolResult = () => {
  const history = mockCallAgent.mock.calls.at(-1)![0];
  return history.at(-1).content[0];
};

beforeEach(() => jest.clearAllMocks());

it("UA.1 marks the question as coming from the phone", async () => {
  mockCallAgent.mockResolvedValueOnce({ type: "answer", text: "Hi" });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(() => result.current.ask("hello"));
  expect(mockCallAgent.mock.calls[0][1]).toMatchObject({ surface: "mobile", properties: context.properties });
});

it("UA.2 runs a lookup without a card", async () => {
  mockCallAgent
    .mockResolvedValueOnce(toolCall("query_home_records", { source: "bills" }))
    .mockResolvedValueOnce({ type: "answer", text: "Two bills." });
  mockRun.mockResolvedValue({ success: true, data: { rows: [] } });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(() => result.current.ask("my bills?"));
  expect(result.current.approval).toBeNull();
  expect(result.current.answer).toBe("Two bills.");
});

it("UA.3 waits on the card for a change, and Approve runs it", async () => {
  mockCallAgent
    .mockResolvedValueOnce(toolCall("add_room", { property_id: "P1", room_name: "Office" }))
    .mockResolvedValueOnce({ type: "answer", text: "Added." });
  mockRun.mockResolvedValue({ success: true, data: { summary: "Room added" } });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(async () => {
    void result.current.ask("add a room called Office");
  });
  await waitFor(() => expect(result.current.approval).not.toBeNull());
  expect(result.current.approval).toMatchObject({ title: "Add a room", tapOnly: false });
  expect(result.current.approval?.fields).toContainEqual({ label: "Home", value: "12 Oak St" });
  expect(mockRun).not.toHaveBeenCalled();
  await act(async () => result.current.approve());
  await waitFor(() => expect(result.current.answer).toBe("Added."));
  expect(mockRun).toHaveBeenCalledWith("add_room", { property_id: "P1", room_name: "Office" });
  expect(result.current.approval).toBeNull();
});

it("UA.4 Cancel sends declined and runs nothing", async () => {
  mockCallAgent
    .mockResolvedValueOnce(toolCall("add_room", { property_id: "P1", room_name: "Office" }))
    .mockResolvedValueOnce({ type: "answer", text: "Okay." });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(async () => {
    void result.current.ask("add a room");
  });
  await waitFor(() => expect(result.current.approval).not.toBeNull());
  await act(async () => result.current.decline());
  await waitFor(() => expect(result.current.answer).toBe("Okay."));
  expect(mockRun).not.toHaveBeenCalled();
  expect(lastToolResult()).toMatchObject({ is_error: true });
  expect(lastToolResult().content).toMatch(/declined/);
});

it("UA.5 a yes approves an everyday change but not a tap-only one; no cancels", async () => {
  mockCallAgent
    .mockResolvedValueOnce(toolCall("save_insurance_policy", { property_id: "P1", renewal_date: "2027-06-30" }))
    .mockResolvedValueOnce({ type: "answer", text: "Left it." });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(async () => {
    void result.current.ask("my policy renews June 30");
  });
  await waitFor(() => expect(result.current.approval?.tapOnly).toBe(true));
  await act(() => result.current.ask("yes"));
  expect(result.current.approval).not.toBeNull();
  expect(result.current.approvalHint).toMatch(/tap Approve/i);
  expect(mockRun).not.toHaveBeenCalled();
  await act(() => result.current.ask("no"));
  await waitFor(() => expect(result.current.answer).toBe("Left it."));

  mockCallAgent
    .mockResolvedValueOnce(toolCall("add_bill", { property_id: "P1" }))
    .mockResolvedValueOnce({ type: "answer", text: "Saved." });
  mockRun.mockResolvedValue({ success: true, data: {} });
  await act(async () => {
    void result.current.ask("add my bill");
  });
  await waitFor(() => expect(result.current.approval?.tapOnly).toBe(false));
  await act(() => result.current.ask("yes", { spoken: true }));
  await waitFor(() => expect(result.current.answer).toBe("Saved."));
  expect(mockRun).toHaveBeenCalledWith("add_bill", { property_id: "P1" });
});

it("UA.6 shows a link a tool returned", async () => {
  mockCallAgent
    .mockResolvedValueOnce(toolCall("open_app_page", { action: "Pay a contractor" }))
    .mockResolvedValueOnce({ type: "answer", text: "Here's the page." });
  mockRun.mockResolvedValue({
    success: true,
    data: { link: { href: "https://homegentic.app/jobs", label: "Pay a contractor" } },
  });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(() => result.current.ask("pay the plumber"));
  expect(result.current.link).toEqual({ href: "https://homegentic.app/jobs", label: "Pay a contractor" });
});

it("UA.7 reads the answer aloud only when the question was spoken", async () => {
  mockCallAgent.mockResolvedValue({ type: "answer", text: "Your water shutoff is by the meter." });
  const { result } = await renderHook(() => useAssistant(buildContext));
  await act(() => result.current.ask("where's the shutoff?"));
  expect(mockSpeak).not.toHaveBeenCalled();
  await act(() => result.current.ask("where's the shutoff?", { spoken: true }));
  expect(mockSpeak).toHaveBeenCalledWith("Your water shutoff is by the meter.", expect.anything());
});
