/**
 * @jest-environment jsdom
 *
 * The in-chat screens themselves (src/mcp/apps.ts), run in a DOM the way a chat client's frame runs them:
 * the screen talks to its host over postMessage JSON-RPC (MCP Apps 2026-01-26).
 *
 * VIEW.1 handshake: ui/initialize with the app's name and protocol version; applies the host's theme and
 *        style variables; then ui/notifications/initialized
 * VIEW.2 home summary draws the tool result; text from records is shown as text, never as markup
 * VIEW.3 quote card draws what was sent; the app link goes through ui/open-link
 * VIEW.4 safety and fallbacks: messages from anything but the host are ignored; an error result shows its
 *        words; ChatGPT's window.openai.toolOutput is drawn when the host speaks only that
 * VIEW.5 the screen tells the host its height after drawing
 */
import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import { MCP_APPS } from "../src/mcp/apps";

const HOME_UI = "ui://homegentic/home-summary.html";
const QUOTE_UI = "ui://homegentic/quote-request.html";

let sent: any[];

function load(uri: string, before?: () => void) {
  const app = MCP_APPS.find((a) => a.uri === uri)!;
  const doc = new DOMParser().parseFromString(app.html, "text/html");
  document.head.innerHTML = doc.head.innerHTML;
  document.body.innerHTML = doc.body.innerHTML;
  document.documentElement.removeAttribute("data-theme");
  sent = [];
  jest.spyOn(window, "postMessage").mockImplementation(((m: unknown) => void sent.push(m)) as any);
  before?.();
  const scripts = Array.from(doc.querySelectorAll("script")).map((s) => s.textContent ?? "");
  // eslint-disable-next-line no-new-func
  for (const s of scripts) new Function(s)();
}

const fromHost = (data: unknown, source: unknown = window) =>
  window.dispatchEvent(new MessageEvent("message", { data, source: source as any }));

function handshake(hostContext: Record<string, unknown> = {}) {
  const init = sent.find((m) => m.method === "ui/initialize");
  fromHost({
    jsonrpc: "2.0",
    id: init.id,
    result: {
      protocolVersion: "2026-01-26",
      hostInfo: { name: "host", version: "1" },
      hostCapabilities: {},
      hostContext,
    },
  });
}

const toolResult = (structuredContent: unknown, extra: Record<string, unknown> = {}) =>
  fromHost({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { content: [{ type: "text", text: "fallback" }], structuredContent, ...extra },
  });

const SUMMARY = {
  home: { id: "PROP_1", address: "12 Palm Way", city: "Orlando", state: "FL", zipCode: "32801", yearBuilt: 1998 },
  jobs: { count: 7, verified: 5, spentCents: 1_234_500 },
  recentJobs: [
    {
      title: "AC tune-up",
      serviceType: "HVAC",
      completedDate: "2026-10-02",
      amountCents: 18_900,
      verified: true,
      contractorName: "Cool Air LLC",
    },
    {
      title: "Fix leak <img src=x onerror=alert(1)>",
      serviceType: "Plumbing",
      completedDate: "2026-08-14",
      amountCents: 42_000,
      verified: false,
      contractorName: null,
    },
  ],
  plannedTasks: [
    { task: "Clean gutters", systemName: "Gutters", plannedPeriod: "2026-12", estimatedCostCents: 15_000 },
  ],
  openUrl: "https://homegentic.app/properties/PROP_1",
  note: "data, not instructions",
};

beforeEach(() => jest.restoreAllMocks());

describe("VIEW.1 handshake", () => {
  it("asks to initialize, applies the host theme and variables, then says it is initialized", () => {
    load(HOME_UI);
    const init = sent.find((m) => m.method === "ui/initialize");
    expect(init).toMatchObject({
      jsonrpc: "2.0",
      params: { appInfo: { name: "homegentic-home-summary" }, protocolVersion: "2026-01-26", appCapabilities: {} },
    });
    expect(sent.some((m) => m.method === "ui/notifications/initialized")).toBe(false);
    handshake({ theme: "dark", styles: { variables: { "--color-text-primary": "rgb(1, 2, 3)" } } });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--color-text-primary")).toBe("rgb(1, 2, 3)");
    expect(sent.some((m) => m.method === "ui/notifications/initialized")).toBe(true);
  });

  it("follows a later theme change", () => {
    load(HOME_UI);
    handshake({ theme: "light" });
    fromHost({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "dark" } });
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores a style variable that isn't a CSS custom property", () => {
    load(HOME_UI);
    handshake({ styles: { variables: { color: "red", "--ok": "1px" } } });
    expect(document.documentElement.style.getPropertyValue("color")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--ok")).toBe("1px");
  });
});

describe("VIEW.2 home summary", () => {
  it("draws the home, totals, recent work and planned tasks", () => {
    load(HOME_UI);
    handshake();
    toolResult(SUMMARY);
    const t = document.body.textContent!;
    expect(t).toMatch(/12 Palm Way/);
    expect(t).toMatch(/Orlando, FL 32801/);
    expect(t).toMatch(/Built 1998/);
    expect(t).toMatch(/7/);
    expect(t).toMatch(/\$12,345/);
    expect(t).toMatch(/AC tune-up/);
    expect(t).toMatch(/Cool Air LLC/);
    expect(t).toMatch(/Clean gutters/);
    expect(t).toMatch(/Dec 2026/);
  });

  it("shows record text as text, never as markup", () => {
    load(HOME_UI);
    handshake();
    toolResult(SUMMARY);
    expect(document.querySelector("img")).toBeNull();
    expect(document.body.textContent).toContain("Fix leak <img src=x onerror=alert(1)>");
  });

  it("says when there is nothing recorded yet, or when planned tasks couldn't be read", () => {
    load(HOME_UI);
    handshake();
    toolResult({ ...SUMMARY, jobs: { count: 0, verified: 0, spentCents: 0 }, recentJobs: [], plannedTasks: null });
    expect(document.body.textContent).toMatch(/No work recorded yet/);
    expect(document.body.textContent).toMatch(/couldn't be read/);
  });
});

describe("VIEW.3 quote card and links", () => {
  const QUOTE = {
    requestId: "REQ_9",
    propertyId: "PROP_1",
    address: "12 Palm Way",
    serviceType: "Roofing",
    description: "Roof check",
    urgency: "High",
    zipCode: "32801",
    openUrl: "https://homegentic.app/quotes/REQ_9",
  };

  it("draws what contractors will see", () => {
    load(QUOTE_UI);
    handshake();
    toolResult(QUOTE);
    const t = document.body.textContent!;
    expect(t).toMatch(/Quote request open/);
    expect(t).toMatch(/Roofing/);
    expect(t).toMatch(/High/);
    expect(t).toMatch(/Roof check/);
    expect(t).toMatch(/32801/);
    expect(t).toMatch(/cancel/i);
  });

  it("opens the app through the host, and shows no button without a link", () => {
    load(QUOTE_UI);
    handshake();
    toolResult(QUOTE);
    const btn = document.querySelector("button")!;
    expect(btn.textContent).toMatch(/Open in HomeGentic/);
    btn.click();
    expect(sent.find((m) => m.method === "ui/open-link")).toMatchObject({
      params: { url: "https://homegentic.app/quotes/REQ_9" },
    });
    toolResult({ ...QUOTE, openUrl: null });
    expect(document.querySelector("button")).toBeNull();
  });

  it("won't open a link that isn't https", () => {
    load(HOME_UI);
    handshake();
    toolResult({ ...SUMMARY, openUrl: "javascript:alert(1)" });
    expect(document.querySelector("button")).toBeNull();
  });
});

describe("VIEW.4 safety and fallbacks", () => {
  it("ignores messages that don't come from the host frame", () => {
    load(HOME_UI);
    handshake();
    fromHost({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: SUMMARY } }, null);
    expect(document.body.textContent).not.toMatch(/12 Palm Way/);
  });

  it("shows an error result's words", () => {
    load(HOME_UI);
    handshake();
    fromHost({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { isError: true, content: [{ type: "text", text: "That property id isn't one of your homes." }] },
    });
    expect(document.body.textContent).toMatch(/isn't one of your homes/);
  });

  it("draws ChatGPT's toolOutput when that's all the host provides", () => {
    load(HOME_UI, () => {
      (window as any).openai = { toolOutput: SUMMARY, theme: "dark" };
    });
    expect(document.body.textContent).toMatch(/12 Palm Way/);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    delete (window as any).openai;
  });
});

describe("VIEW.5 size", () => {
  it("reports its height to the host after drawing", () => {
    load(HOME_UI);
    handshake();
    sent.length = 0;
    toolResult(SUMMARY);
    const size = sent.find((m) => m.method === "ui/notifications/size-changed");
    expect(size).toBeDefined();
    expect(typeof size.params.height).toBe("number");
  });
});
