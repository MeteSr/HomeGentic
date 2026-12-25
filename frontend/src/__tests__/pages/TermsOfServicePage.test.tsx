/**
 * TermsOfServicePage — mostly static legal content; the real structural
 * logic worth locking down is the SECTIONS-driven rendering, mirroring
 * PrivacyPolicyPage's pattern.
 */

import { render, screen, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import TermsOfServicePage from "@/pages/TermsOfServicePage";

function renderPage() {
  return render(<MemoryRouter><TermsOfServicePage /></MemoryRouter>);
}

describe("TermsOfServicePage", () => {
  it("renders the page title and effective date", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Terms of Service" })).toBeInTheDocument();
    expect(screen.getByText(/Effective date:/)).toBeInTheDocument();
  });

  it("renders a numbered heading for every section, in order", () => {
    renderPage();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.length).toBeGreaterThan(10);
    expect(headings[0]).toHaveTextContent("Acceptance of Terms");
    expect(headings[headings.length - 1]).toHaveTextContent("Contact Us");
  });

  it("renders a table of contents entry for every section", () => {
    renderPage();
    const toc = screen.getByRole("navigation", { name: "Table of contents" });
    const links = within(toc).getAllByRole("link");
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(links.length).toBe(headings.length);
  });

  it("includes the AI-generated content disclaimer section", () => {
    renderPage();
    expect(screen.getByText("AI-Generated Content and Recommendations")).toBeInTheDocument();
  });

  it("covers AI agents that act for a contractor, and names what they can't do", () => {
    renderPage();
    const heading = screen.getByRole("heading", { name: /AI Agents Acting for Contractors/ });
    const section = heading.closest("section")!;
    expect(section).toHaveTextContent(/you are responsible for everything your agent sends/i);
    expect(section).toHaveTextContent(/real bids from you/i);
    expect(section).toHaveTextContent(/referral fee/i);
    expect(section).toHaveTextContent(/labelled/i);
    expect(section).toHaveTextContent(/cannot accept work, sign jobs, take or make payments/i);
    expect(section).toHaveTextContent(/revoke/i);
    expect(section).toHaveTextContent(/not an endorsement/i);
    expect(section).toHaveTextContent(/turn off offers from contractors' assistants/i);
    // Agent registrations are public, except the quote limit.
    expect(section).toHaveTextContent(/anyone can check an agent's key/i);
    expect(section).toHaveTextContent(/not your quote limit/i);
  });

  it("shows the effective date of the latest terms", () => {
    renderPage();
    expect(screen.getByText(/Effective date: December 25, 2026/)).toBeInTheDocument();
  });
});

describe("TermsOfServicePage — Bid to List", () => {
  it("says who holds the licence, that brokerages pay the referral fee, and discloses affiliated brokerages", () => {
    renderPage();
    const section = screen.getByRole("heading", { name: /Bid to List \(Sellers, Agents and Brokerages\)/ }).closest("section")!;
    expect(section).toHaveAttribute("id", "bid-to-list");
    expect(section).toHaveTextContent(/licensed Florida real estate broker/);
    expect(section).toHaveTextContent(/free for sellers/i);
    expect(section).toHaveTextContent(/no one at HomeGentic can see a bid's terms before the seller does/i);
    expect(section).toHaveTextContent(/the chosen agent's brokerage owes HomeGentic, Inc\. the referral fee/i);
    expect(section).toHaveTextContent(/the agent never pays it personally/i);
    expect(section).toHaveTextContent(/within 30 days/i);
    expect(section).toHaveTextContent(/may also own another brokerage, which may bid/i);
    expect(section).toHaveTextContent(/without saying which bid/i);
  });
});

describe("TermsOfServicePage — if HomeGentic shuts down", () => {
  it("commits to notice, a read-only period and export", () => {
    renderPage();
    const section = screen.getByRole("heading", { name: /If HomeGentic Shuts Down/ }).closest("section")!;
    expect(section).toHaveTextContent(/at least 90 days before/);
    expect(section).toHaveTextContent(/read-only/);
    expect(section).toHaveTextContent(/at least 12 months/);
    expect(section).toHaveTextContent(/signed copies .* stay checkable/i);
  });
});
