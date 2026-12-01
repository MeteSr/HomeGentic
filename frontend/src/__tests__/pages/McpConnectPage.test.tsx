/**
 * /connect: an AI assistant's sign-in (services/mcpConnect.ts). The page names the assistant, says what it
 * can and can't do and for how long, asks Internet Identity for a delegation to the Worker's key, and sends
 * the chain to the Worker. Cancel tells the Worker access was denied.
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const m = vi.hoisted(() => ({
  parse: vi.fn(),
  callback: vi.fn(),
  error: vi.fn(),
  openChannel: vi.fn(),
  requestDelegation: vi.fn(),
  closeChannel: vi.fn(),
  signerOpts: [] as unknown[],
}));

vi.mock("@/services/mcpConnect", () => ({
  parseConnectRequest: m.parse,
  connectCallbackUrl: m.callback,
  connectErrorUrl: m.error,
  CONNECT_TTL_NS: 99n,
}));
vi.mock("@/services/actor", () => ({ II_URL: "https://id.ai", iiDerivationOrigin: () => "https://app.example" }));
vi.mock("@icp-sdk/signer", () => ({
  Signer: class {
    constructor(opts: unknown) {
      m.signerOpts.push(opts);
    }
    openChannel = m.openChannel;
    requestDelegation = m.requestDelegation;
    closeChannel = m.closeChannel;
  },
}));
vi.mock("@icp-sdk/signer/web", () => ({
  PostMessageTransport: class {
    constructor(public opts: unknown) {}
  },
}));
vi.mock("@icp-sdk/core/identity", () => ({ Ed25519PublicKey: { fromDer: (der: unknown) => ({ der }) } }));
vi.mock("@/components/PageHead", () => ({ PageHead: () => null }));

import McpConnectPage from "@/pages/McpConnectPage";

const REQUEST = { state: "s1", publicKeyDer: new Uint8Array([1, 2]), client: "Claude" };
const realLocation = window.location;
let assigned: string[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  m.signerOpts.length = 0;
  m.closeChannel.mockResolvedValue(undefined);
  assigned = [];
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      ...realLocation,
      search: "?state=s1",
      set href(v: string) {
        assigned.push(v);
      },
    },
  });
});
afterEach(() => {
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("McpConnectPage", () => {
  it("says the link doesn't work for a missing or bad request", () => {
    m.parse.mockReturnValue(null);
    render(<McpConnectPage />);
    expect(screen.getByRole("heading", { name: "This link doesn't work" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the assistant, what it can do, and for how long", () => {
    m.parse.mockReturnValue(REQUEST);
    render(<McpConnectPage />);
    expect(screen.getByRole("heading", { name: "Connect Claude to HomeGentic" })).toBeInTheDocument();
    expect(screen.getByText(/up to 30 days/)).toBeInTheDocument();
    expect(screen.getByText(/open quote requests/i)).toBeInTheDocument();
    expect(screen.getByText(/can't accept bids, pay, sign, share reports or transfer anything/i)).toBeInTheDocument();
    expect(screen.getByText(/Settings → AI assistants/)).toBeInTheDocument();
  });

  it("asks II for a 30-day delegation to the Worker's key and sends it to the Worker", async () => {
    m.parse.mockReturnValue(REQUEST);
    m.requestDelegation.mockResolvedValue({ chain: true });
    m.callback.mockReturnValue("https://worker.test/mcp/callback?state=s1&delegation=x");
    render(<McpConnectPage />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Internet Identity" }));

    expect(await screen.findByRole("heading", { name: "Connected" })).toBeInTheDocument();
    expect(m.signerOpts[0]).toMatchObject({ derivationOrigin: "https://app.example" });
    expect(m.requestDelegation).toHaveBeenCalledWith({ publicKey: { der: REQUEST.publicKeyDer }, maxTimeToLive: 99n });
    expect(m.callback).toHaveBeenCalledWith({ chain: true }, "s1");
    expect(assigned).toEqual(["https://worker.test/mcp/callback?state=s1&delegation=x"]);
    expect(m.closeChannel).toHaveBeenCalled();
  });

  it("shows a retry message when II doesn't finish", async () => {
    m.parse.mockReturnValue(REQUEST);
    m.openChannel.mockRejectedValue(new Error("window closed"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<McpConnectPage />);
    fireEvent.click(screen.getByRole("button", { name: "Continue with Internet Identity" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in didn't finish");
    expect(screen.getByRole("button", { name: "Continue with Internet Identity" })).toBeEnabled();
    expect(assigned).toEqual([]);
  });

  it("Cancel tells the assistant access was denied", () => {
    m.parse.mockReturnValue(REQUEST);
    m.error.mockReturnValue("https://worker.test/mcp/callback?state=s1&error=access_denied");
    render(<McpConnectPage />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(m.error).toHaveBeenCalledWith("s1");
    expect(assigned).toEqual(["https://worker.test/mcp/callback?state=s1&error=access_denied"]);
    expect(m.requestDelegation).not.toHaveBeenCalled();
  });
});
