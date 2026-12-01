/**
 * /ai-assistants: the public help page for the HomeGentic app in Claude and
 * ChatGPT. Both directories ask for it as the listing's documentation, so it
 * must say how to connect, what the app can and can't do, how data is
 * handled, how to disconnect and how to get support, and its list of what the
 * app can do must match the server's tools.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "fs";
import { resolve } from "path";
import AssistantHelpPage from "@/pages/AssistantHelpPage";
import { SUPPORT_EMAIL } from "@/utils/support";

const MCP_TOOLS_SRC = readFileSync(resolve(__dirname, "../../../../agents/voice/src/mcp/tools.ts"), "utf8");
const MCP_OAUTH_SRC = readFileSync(resolve(__dirname, "../../../../agents/voice/src/mcp/oauth.ts"), "utf8");

function renderPage(props: { serverUrl?: string | null } = {}) {
  return render(
    <MemoryRouter>
      <AssistantHelpPage {...props} />
    </MemoryRouter>,
  );
}

describe("AssistantHelpPage", () => {
  it("has one main heading and a section for each thing the directories ask about", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/HomeGentic in Claude and ChatGPT/);
    for (const name of [
      /connect in claude/i,
      /connect in chatgpt/i,
      /what it can do/i,
      /what it can't do/i,
      /your data/i,
      /disconnect/i,
      /troubleshooting/i,
      /get help/i,
    ]) {
      expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    }
  });

  it("lists every tool the server offers, by the title the assistant shows", () => {
    renderPage();
    const titles = [...MCP_TOOLS_SRC.matchAll(/^ {4}title: "([^"]+)"/gm)].map((m) => m[1]);
    expect(titles.length).toBeGreaterThanOrEqual(5);
    for (const title of titles) expect(screen.getByText(title)).toBeInTheDocument();
  });

  it("says what it can't do, matching the consent page", () => {
    renderPage();
    expect(MCP_OAUTH_SRC).toMatch(/can't accept bids, pay, sign, share reports or transfer anything/);
    expect(screen.getByText(/can't accept bids, pay, sign, share reports or transfer anything/)).toBeInTheDocument();
  });

  it("names the 30-day limit the server enforces", () => {
    renderPage();
    expect(MCP_OAUTH_SRC).toMatch(/MAX_GRANT_MS = 30 \* 24 \* 60 \* 60 \* 1000/);
    expect(screen.getAllByText(/30 days/).length).toBeGreaterThan(0);
  });

  it("explains disconnecting in Settings → AI assistants, with a link there", () => {
    renderPage();
    expect(screen.getByRole("link", { name: /Settings → AI assistants/ })).toHaveAttribute(
      "href",
      "/settings?tab=assistants",
    );
  });

  it("links the privacy policy section that covers the app", () => {
    renderPage();
    expect(screen.getByRole("link", { name: /privacy policy/i })).toHaveAttribute("href", "/privacy#sharing");
  });

  it("gives the support address as a mail link", () => {
    renderPage();
    expect(screen.getByRole("link", { name: SUPPORT_EMAIL })).toHaveAttribute("href", `mailto:${SUPPORT_EMAIL}`);
  });

  it("shows no custom connector address until one is set", () => {
    renderPage({ serverUrl: null });
    expect(screen.queryByText(/custom connector/i)).not.toBeInTheDocument();
  });

  it("shows the custom connector address, ending in /mcp, when one is set", () => {
    renderPage({ serverUrl: "https://agent.example.test" });
    expect(screen.getAllByText(/custom connector/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText("https://agent.example.test/mcp").length).toBeGreaterThan(0);
  });
});
