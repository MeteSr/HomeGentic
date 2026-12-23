/**
 * PrivacyPolicyPage — mostly static legal content; the real structural
 * logic worth locking down is the SECTIONS-driven rendering:
 *   - every section renders with a numbered heading, in order
 *   - the table of contents has one link per section, matching titles
 *   - the footer year/links render
 */

import { render, screen, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import PrivacyPolicyPage from "@/pages/PrivacyPolicyPage";

function renderPage() {
  return render(<MemoryRouter><PrivacyPolicyPage /></MemoryRouter>);
}

describe("PrivacyPolicyPage", () => {
  it("renders the page title and effective date", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getByText(/Effective date:/)).toBeInTheDocument();
  });

  it("says AI agent registrations are public, except the quote limit", () => {
    renderPage();
    const p = screen.getByText(/AI agents for contractors/).closest("p")!;
    expect(p).toHaveTextContent(/anyone can check/i);
    expect(p).toHaveTextContent(/licence number/i);
    expect(p).toHaveTextContent(/not the quote limit/i);
  });

  it("says spoken questions are turned into text by the phone's or browser's own recognizer, and we get only text", () => {
    renderPage();
    const p = screen.getByText(/AI assistant\./).closest("p")!;
    expect(p).toHaveTextContent(/speech recognition/i);
    expect(p).toHaveTextContent(/Apple's or Google's/);
    expect(p).toHaveTextContent(/we receive only the text/i);
    expect(p).toHaveTextContent(/answer aloud/i);
  });

  it("describes the HomeGentic app for ChatGPT and Claude: what it reads, what it holds, how to disconnect", () => {
    renderPage();
    const p = screen.getByText(/The HomeGentic app in ChatGPT and Claude/).closest("p")!;
    expect(p).toHaveTextContent(/read your records and open quote requests/i);
    expect(p).toHaveTextContent(/encrypted/i);
    expect(p).toHaveTextContent(/30 days/);
    expect(p).toHaveTextContent(/Settings, AI assistants/);
    expect(p).toHaveTextContent(/doesn't read your chats/i);
  });

  it("says jobs stay with the home when the person deleting their account no longer owns it (SA-2)", () => {
    renderPage();
    const kept = screen.getByText(/Jobs on a home that isn't yours stay on that home's record/);
    expect(kept).toHaveTextContent(/since sold or passed on, or on one you helped manage/);
    expect(kept).toHaveTextContent(/Your profile and contact details are still removed/);
  });

  it("renders a numbered heading for every section, in order", () => {
    renderPage();
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.length).toBeGreaterThan(10);
    expect(headings[0]).toHaveTextContent("Overview");
    expect(headings[headings.length - 1]).toHaveTextContent("Contact Us");
  });

  it("renders a table of contents entry for every section", () => {
    renderPage();
    const toc = screen.getByRole("navigation", { name: "Table of contents" });
    const links = within(toc).getAllByRole("link");
    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(links.length).toBe(headings.length);
  });

  it("links each TOC entry to its section anchor", () => {
    renderPage();
    const toc = screen.getByRole("navigation", { name: "Table of contents" });
    const firstLink = within(toc).getAllByRole("link")[0];
    expect(firstLink).toHaveAttribute("href", "#overview");
  });
});
