/**
 * Ease-of-use step 5: the phone's assistant sheet.
 *
 * AS.1 a change shows the approval card; Approve and Cancel answer it
 * AS.2 a tap-only card says it needs a tap; an everyday one says yes works
 * AS.3 the text box stays open while the card is up, so "yes" can be typed
 * AS.4 a link the assistant found opens on homegentic.app
 * AS.5 the mic listens, shows live words, and asks the spoken question
 * AS.6 no mic when the phone has no speech recognizer; mic errors show
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

const mockAssistant = {
  status: "idle" as string,
  question: null as string | null,
  answer: "",
  error: null as string | null,
  approval: null as any,
  approvalHint: null as string | null,
  link: null as any,
  ask: jest.fn(),
  approve: jest.fn(),
  decline: jest.fn(),
  reset: jest.fn(),
};
const mockSpeech = {
  available: true,
  listening: false,
  transcript: "",
  error: null as string | null,
  start: jest.fn(),
  stop: jest.fn(),
};
let mockOnFinal: ((t: string) => void) | null = null;
const mockOpen = jest.fn();

jest.mock("../../hooks/useAssistant", () => ({ useAssistant: () => mockAssistant }));
jest.mock("../../hooks/useSpeechInput", () => ({
  useSpeechInput: (onFinal: (t: string) => void) => {
    mockOnFinal = onFinal;
    return mockSpeech;
  },
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (...a: unknown[]) => mockOpen(...a) }));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../services/agentContext", () => ({ loadContractorContext: jest.fn(), loadHomeownerContext: jest.fn() }));
jest.mock("../../context/AppData", () => ({
  useAppData: () => ({
    askOpen: true,
    closeAsk: jest.fn(),
    refreshUsage: jest.fn(),
    openProps: jest.fn(),
    contractor: false,
    pro: true,
    tier: "Pro",
    limits: { agentCalls: 10 },
    usage: null,
    activeProperty: { street: "12 Oak St" },
  }),
}));

import { AssistantSheet } from "../../components/AssistantSheet";

const card = (tapOnly: boolean) => ({
  title: tapOnly ? "Save your insurance policy" : "Add a room",
  note: "Adds it to your home's record.",
  fields: [
    { label: "Home", value: "12 Oak St" },
    { label: "Room", value: "Office" },
  ],
  tapOnly,
  warning: tapOnly ? "This replaces the policy on file." : undefined,
});

beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockAssistant, {
    status: "idle",
    question: null,
    answer: "",
    error: null,
    approval: null,
    approvalHint: null,
    link: null,
  });
  Object.assign(mockSpeech, { available: true, listening: false, transcript: "", error: null });
});

it("AS.1 shows the approval card; Approve and Cancel answer it", async () => {
  Object.assign(mockAssistant, { status: "thinking", question: "add a room called Office", approval: card(false) });
  await render(<AssistantSheet />);
  expect(screen.getByText("Add a room")).toBeTruthy();
  expect(screen.getByText("Adds it to your home's record.")).toBeTruthy();
  expect(screen.getByText("Office")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Approve" }));
  expect(mockAssistant.approve).toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockAssistant.decline).toHaveBeenCalled();
});

it("AS.2 a tap-only card says it needs a tap and shows its warning", async () => {
  Object.assign(mockAssistant, {
    status: "thinking",
    question: "policy",
    approval: card(true),
    approvalHint: "This change needs you to tap Approve.",
  });
  await render(<AssistantSheet />);
  expect(screen.getByText("This replaces the policy on file.")).toBeTruthy();
  expect(screen.getAllByText(/needs you to tap Approve|needs a tap on Approve/).length).toBeGreaterThan(0);
  expect(screen.queryByText(/say or type yes or no/i)).toBeNull();
});

it("AS.2 an everyday card says a yes works", async () => {
  Object.assign(mockAssistant, { status: "thinking", question: "room", approval: card(false) });
  await render(<AssistantSheet />);
  expect(screen.getByText(/say or type yes or no/i)).toBeTruthy();
});

it("AS.3 the text box stays open while the card is up, and a typed yes goes to the assistant", async () => {
  Object.assign(mockAssistant, { status: "thinking", question: "room", approval: card(false) });
  await render(<AssistantSheet />);
  const input = screen.getByLabelText("Ask a question");
  expect(input.props.editable).toBe(true);
  await fireEvent.changeText(input, "yes");
  await fireEvent(input, "submitEditing");
  expect(mockAssistant.ask).toHaveBeenCalledWith("yes");
});

it("AS.4 opens a link the assistant found", async () => {
  Object.assign(mockAssistant, {
    status: "answered",
    question: "pay",
    answer: "Here's the page.",
    link: { href: "https://homegentic.app/jobs", label: "Pay a contractor" },
  });
  await render(<AssistantSheet />);
  await fireEvent.press(screen.getByRole("button", { name: "Pay a contractor" }));
  expect(mockOpen).toHaveBeenCalledWith("https://homegentic.app/jobs");
});

it("AS.5 the mic listens, shows live words and asks the spoken question", async () => {
  const view = await render(<AssistantSheet />);
  await fireEvent.press(screen.getByRole("button", { name: "Speak a question" }));
  expect(mockSpeech.start).toHaveBeenCalled();
  Object.assign(mockSpeech, { listening: true, transcript: "where is the" });
  await view.rerender(<AssistantSheet />);
  expect(screen.getByText("where is the")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "Stop listening" }));
  expect(mockSpeech.stop).toHaveBeenCalled();
  mockOnFinal!("where is the water shutoff");
  expect(mockAssistant.ask).toHaveBeenCalledWith("where is the water shutoff", { spoken: true });
});

it("AS.6 hides the mic without a recognizer and shows mic errors", async () => {
  Object.assign(mockSpeech, { available: false });
  const view = await render(<AssistantSheet />);
  expect(screen.queryByRole("button", { name: "Speak a question" })).toBeNull();
  Object.assign(mockSpeech, { available: true, error: "Turn on the microphone in Settings." });
  await view.rerender(<AssistantSheet />);
  expect(screen.getByText("Turn on the microphone in Settings.")).toBeTruthy();
});
