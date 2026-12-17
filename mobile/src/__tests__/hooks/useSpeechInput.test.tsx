/**
 * Ease-of-use step 5: the assistant's mic really listens.
 *
 * SI.1 hidden when the phone has no speech recognizer (no speech module: useSpeechInputMissing.test.tsx)
 * SI.2 start asks for permission, then listens in US English with live text
 * SI.3 live words show while speaking; the final words are handed over once
 * SI.4 a refused permission says where to turn it on, and nothing starts
 * SI.5 stop ends listening; an error explains itself and stops listening
 */
import { act, renderHook } from "@testing-library/react-native";

type Handler = (e: unknown) => void;
const handlers: Record<string, Handler> = {};
const mockModule = {
  isRecognitionAvailable: jest.fn(() => true),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  start: jest.fn(),
  stop: jest.fn(),
  abort: jest.fn(),
  addListener: jest.fn((name: string, fn: Handler) => {
    handlers[name] = fn;
    return { remove: jest.fn() };
  }),
};
jest.mock("expo-speech-recognition", () => ({
  get ExpoSpeechRecognitionModule() {
    return mockModule;
  },
}));

import { useSpeechInput } from "../../hooks/useSpeechInput";

const fire = (name: string, e: unknown = null) =>
  act(() => {
    handlers[name]?.(e);
  });
const result = (transcript: string, isFinal: boolean) => ({
  isFinal,
  results: [{ transcript, confidence: 0.9, segments: [] }],
});

beforeEach(() => {
  jest.clearAllMocks();
  mockModule.isRecognitionAvailable.mockImplementation(() => true);
  mockModule.requestPermissionsAsync.mockResolvedValue({ granted: true });
});

it("SI.1 is unavailable when the phone has no speech recognizer", async () => {
  mockModule.isRecognitionAvailable.mockReturnValue(false);
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  expect(r.current.available).toBe(false);
});

it("SI.1 is unavailable when the native module throws", async () => {
  mockModule.isRecognitionAvailable.mockImplementation(() => {
    throw new Error("no module");
  });
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  expect(r.current.available).toBe(false);
});

it("SI.2 asks for permission, then listens in US English with live results", async () => {
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  expect(r.current.available).toBe(true);
  await act(() => r.current.start());
  expect(mockModule.requestPermissionsAsync).toHaveBeenCalled();
  expect(mockModule.start).toHaveBeenCalledWith(expect.objectContaining({ lang: "en-US", interimResults: true }));
  expect(r.current.listening).toBe(true);
});

it("SI.3 shows live words and hands over the final words once", async () => {
  const onFinal = jest.fn();
  const { result: r } = await renderHook(() => useSpeechInput(onFinal));
  await act(() => r.current.start());
  await fire("result", result("where is the", false));
  expect(r.current.transcript).toBe("where is the");
  expect(onFinal).not.toHaveBeenCalled();
  await fire("result", result("where is the water shutoff", true));
  expect(onFinal).toHaveBeenCalledTimes(1);
  expect(onFinal).toHaveBeenCalledWith("where is the water shutoff");
  expect(r.current.transcript).toBe("");
  await fire("end");
  expect(r.current.listening).toBe(false);
  expect(onFinal).toHaveBeenCalledTimes(1);
});

it("SI.3 ignores an empty final result", async () => {
  const onFinal = jest.fn();
  const { result: r } = await renderHook(() => useSpeechInput(onFinal));
  await act(() => r.current.start());
  await fire("result", result("  ", true));
  expect(onFinal).not.toHaveBeenCalled();
});

it("SI.4 a refused permission says where to turn it on and doesn't listen", async () => {
  mockModule.requestPermissionsAsync.mockResolvedValue({ granted: false });
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  await act(() => r.current.start());
  expect(mockModule.start).not.toHaveBeenCalled();
  expect(r.current.listening).toBe(false);
  expect(r.current.error).toMatch(/Settings/);
  expect(r.current.error).toMatch(/microphone/i);
});

it("SI.5 stop ends listening", async () => {
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  await act(() => r.current.start());
  await act(async () => r.current.stop());
  expect(mockModule.stop).toHaveBeenCalled();
  expect(r.current.listening).toBe(false);
});

it("SI.5 an error stops listening and explains itself", async () => {
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  await act(() => r.current.start());
  await fire("error", { error: "no-speech", message: "" });
  expect(r.current.listening).toBe(false);
  expect(r.current.error).toMatch(/didn't catch/i);
  await fire("error", { error: "not-allowed", message: "" });
  expect(r.current.error).toMatch(/Settings/);
  await fire("error", { error: "network", message: "" });
  expect(r.current.error).toMatch(/type/i);
  await fire("error", { error: "aborted", message: "" });
  expect(r.current.error).toBeNull();
});

it("SI.5 a new start clears the last error", async () => {
  const { result: r } = await renderHook(() => useSpeechInput(jest.fn()));
  await act(() => r.current.start());
  await fire("error", { error: "network", message: "" });
  await act(() => r.current.start());
  expect(r.current.error).toBeNull();
});
