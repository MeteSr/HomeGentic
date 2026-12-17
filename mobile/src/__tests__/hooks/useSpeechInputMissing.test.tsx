/**
 * SI.1 (continued): an app build without the native speech module (an older
 * binary, Expo Go) has no mic, and nothing crashes. Not mocked here, so
 * jest-expo throws on the native module the way such a build would.
 */
import { act, renderHook } from "@testing-library/react-native";
import { useSpeechInput } from "../../hooks/useSpeechInput";

it("SI.1 is unavailable, and start does nothing, when the build has no speech module", async () => {
  const { result } = await renderHook(() => useSpeechInput(jest.fn()));
  expect(result.current.available).toBe(false);
  await act(() => result.current.start());
  expect(result.current.listening).toBe(false);
  expect(result.current.error).toBeNull();
});
