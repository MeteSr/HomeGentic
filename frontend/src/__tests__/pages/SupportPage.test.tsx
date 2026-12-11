/**
 * SupportPage — real logic worth locking down:
 *   - FAQ rows toggle open/closed on click, showing/hiding the answer
 *   - the FAQ count label matches the actual number of FAQs
 *   - the response-time table renders one row per tier
 */

import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";
import SupportPage from "@/pages/SupportPage";
import { SUPPORT_EMAIL } from "@/utils/support";
import { SCAM_WARNING } from "@homegentic/shared/scamWarning";

function renderPage() {
  return render(<MemoryRouter><SupportPage /></MemoryRouter>);
}

describe("SupportPage — FAQ", () => {
  it("starts with all FAQ answers collapsed", () => {
    renderPage();
    expect(screen.queryByText(/Yes — cancel any time from Settings/)).not.toBeInTheDocument();
  });

  it("expands an FAQ answer on click, and collapses it again on a second click", () => {
    renderPage();
    const question = screen.getByText("Can I cancel my subscription at any time?");
    fireEvent.click(question);
    expect(screen.getByText(/Yes — cancel any time from Settings/)).toBeInTheDocument();

    fireEvent.click(question);
    expect(screen.queryByText(/Yes — cancel any time from Settings/)).not.toBeInTheDocument();
  });

  it("sets aria-expanded to reflect open state", () => {
    renderPage();
    const button = screen.getByText("Can I cancel my subscription at any time?").closest("button")!;
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
  });

  it("shows the correct FAQ count label", () => {
    renderPage();
    expect(screen.getByText("12 QUESTIONS")).toBeInTheDocument();
  });
});

describe("SupportPage — response times table", () => {
  it("renders one row per support tier", () => {
    renderPage();
    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.getByText("ContractorPro")).toBeInTheDocument();
    expect(screen.getAllByText("Next business day").length).toBeGreaterThan(0);
  });
});

describe("SupportPage — links", () => {
  it("links the help page for the HomeGentic app in Claude and ChatGPT", () => {
    renderPage();
    expect(screen.getByRole("link", { name: /AI assistants/ })).toHaveAttribute("href", "/ai-assistants");
  });

  it("mails the one support address", () => {
    renderPage();
    expect(screen.getByRole("link", { name: SUPPORT_EMAIL })).toHaveAttribute("href", `mailto:${SUPPORT_EMAIL}`);
  });
});

describe("SupportPage — fake messages (ICPSwap audit F7)", () => {
  it("says how HomeGentic contacts you and what it never asks for", () => {
    renderPage();
    fireEvent.click(screen.getByText("How does HomeGentic contact me? Is this message really from you?"));
    expect(screen.getByText(SCAM_WARNING)).toBeInTheDocument();
    expect(SCAM_WARNING).toContain(SUPPORT_EMAIL);
  });

  it("sends Internet Identity recovery to id.ai, its current address", () => {
    renderPage();
    fireEvent.click(screen.getByText("I lost access to my Internet Identity. Can you help?"));
    expect(screen.getByText(/Visit id\.ai and follow the recovery flow/)).toBeInTheDocument();
    expect(screen.queryByText(/identity\.ic0\.app/)).not.toBeInTheDocument();
  });
});
