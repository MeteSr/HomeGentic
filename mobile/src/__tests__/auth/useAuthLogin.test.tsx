/** Signing in: which address the auth browser waits for, and what may complete it (SA-14). */
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { Platform } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useAuth } from "../../auth/useAuth";
import { saveAuth } from "../../auth/authStorage";

jest.mock("expo-web-browser", () => ({ openAuthSessionAsync: jest.fn(), dismissBrowser: jest.fn() }));
jest.mock("expo-linking", () => ({ addEventListener: jest.fn(() => ({ remove: jest.fn() })) }));
jest.mock("../../auth/authStorage", () => ({
  loadAuth: jest.fn().mockResolvedValue(null),
  saveAuth: jest.fn().mockResolvedValue(undefined),
  clearAuth: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../../auth/biometricService", () => ({ authenticateWithBiometrics: jest.fn() }));

const open = WebBrowser.openAuthSessionAsync as jest.Mock;

async function signIn(result: { type: string; url?: string }) {
  open.mockResolvedValue(result);
  const { result: hook } = await renderHook(() => useAuth());
  await waitFor(() => expect(hook.current.authState.status).toBe("idle"));
  await act(() => hook.current.login());
  return hook.current.authState;
}
const onVersion = (version: string) => jest.spyOn(Platform, "Version", "get").mockReturnValue(version as never);

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

it("waits for the verified link, asking iOS for an https return", async () => {
  onVersion("18.2");
  await signIn({ type: "cancel" });
  expect(open).toHaveBeenCalledWith(
    expect.stringMatching(/^https:\/\/homegentic\.app\/mobile-auth\?pubkey=[0-9a-f]{88}&/),
    "https://homegentic.app/mobile-auth/return",
    { preferUniversalLinks: true },
  );
});

it("waits for the app's scheme on an iPhone that can't return to a link", async () => {
  onVersion("16.7.10");
  await signIn({ type: "cancel" });
  expect(open).toHaveBeenCalledWith(expect.any(String), "homegentic://auth", { preferUniversalLinks: false });
});

it("refuses a return that isn't for this sign-in's key", async () => {
  onVersion("18.2");
  const someoneElses = btoa(
    JSON.stringify({
      publicKey: "aa",
      delegations: [{ delegation: { pubkey: "bb", expiration: "ff" }, signature: "cc" }],
    }),
  );
  const state = await signIn({
    type: "success",
    url: `https://homegentic.app/mobile-auth/return#delegation=${encodeURIComponent(someoneElses)}&pubkey=aa`,
  });
  expect(state).toMatchObject({ status: "error" });
  expect(saveAuth).not.toHaveBeenCalled();
});
