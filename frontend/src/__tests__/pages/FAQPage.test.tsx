/**
 * FAQPage — real logic worth locking down:
 *   - each FAQ starts collapsed, with the answer not rendered
 *   - clicking a question toggles ONLY its own answer, leaving
 *     siblings untouched
 *   - clicking an open question again collapses it
 */

import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import FAQPage from "@/pages/FAQPage";

function renderPage() {
  return render(<MemoryRouter><FAQPage /></MemoryRouter>);
}

const Q1 = "How do I prove my home maintenance history to buyers?";
const A1 = /HomeGentic creates a blockchain-backed record/;
const Q2 = "What are home maintenance records and why do they matter for sale?";
const A2 = /Home maintenance records are documented proof/;

describe("FAQPage — collapsed by default", () => {
  it("does not render any answers until a question is clicked", () => {
    renderPage();
    expect(screen.getByText(Q1)).toBeInTheDocument();
    expect(screen.queryByText(A1)).not.toBeInTheDocument();
    expect(screen.queryByText(A2)).not.toBeInTheDocument();
  });
});

describe("FAQPage — toggle behavior", () => {
  it("expands only the clicked question's answer", () => {
    renderPage();
    fireEvent.click(screen.getByText(Q1));

    expect(screen.getByText(A1)).toBeInTheDocument();
    expect(screen.queryByText(A2)).not.toBeInTheDocument();
  });

  it("expanding a second question leaves the first expanded too (independent state)", () => {
    renderPage();
    fireEvent.click(screen.getByText(Q1));
    fireEvent.click(screen.getByText(Q2));

    expect(screen.getByText(A1)).toBeInTheDocument();
    expect(screen.getByText(A2)).toBeInTheDocument();
  });

  it("collapses an open question when clicked again", () => {
    renderPage();
    fireEvent.click(screen.getByText(Q1));
    expect(screen.getByText(A1)).toBeInTheDocument();

    fireEvent.click(screen.getByText(Q1));
    expect(screen.queryByText(A1)).not.toBeInTheDocument();
  });
});

// 2026-12-17 positioning pass: an honest answer to "why not just use a
// general AI", and three answers that claimed more than the app does.
function openAll() {
  const utils = renderPage();
  const questions = Array.from(utils.container.querySelectorAll("p")).filter((p) => p.textContent?.trim().endsWith("?"));
  for (const q of questions) fireEvent.click(q);
  return utils.container.textContent ?? "";
}

describe("FAQPage — general AI and accurate claims", () => {
  it("answers why not just use ChatGPT or Claude, conceding what it does well", () => {
    renderPage();
    fireEvent.click(screen.getByText("Why not just upload my receipts to ChatGPT or Claude and ask it questions?"));
    expect(screen.getByText(/a general AI with a folder of PDFs works well/)).toBeInTheDocument();
    expect(screen.getByText(/the contractor signs the job too/)).toBeInTheDocument();
    expect(screen.getByText(/hand the HomeGentic record to your buyer at closing/)).toBeInTheDocument();
  });

  it("makes no sale-price promise, no 'under your control' claim and no general credentials claim", () => {
    const text = openAll();
    expect(text).not.toMatch(/sell faster/i);
    expect(text).not.toMatch(/higher prices/i);
    expect(text).not.toMatch(/under your control/i);
    expect(text).not.toMatch(/linked to contractor credentials/i);
    expect(text).toMatch(/Florida licence check/);
  });
});

describe("FAQPage — what happens to your records", () => {
  it("promises notice, a read-only year and an export anyone can check if HomeGentic shuts down", () => {
    renderPage();
    fireEvent.click(screen.getByText("What happens to my data if HomeGentic shuts down?"));
    const a = screen.getByText(/at least 90 days/);
    expect(a).toHaveTextContent(/read-only/);
    expect(a).toHaveTextContent(/at least 12 months/);
    expect(a).toHaveTextContent(/printable house history/);
    expect(a).toHaveTextContent(/with or without HomeGentic/);
  });

  it("doesn't claim that nobody but you can ever see the data", () => {
    renderPage();
    fireEvent.click(screen.getByText("Is my maintenance data private?"));
    const a = screen.getByText(/Your records are stored on the Internet Computer/);
    expect(a).toHaveTextContent(/Inside HomeGentic, only you and the people you share/);
    expect(a).toHaveTextContent(/machines that run the Internet Computer store it/);
  });

  it("says records, export, checking and handoff are never behind a paid plan", () => {
    renderPage();
    fireEvent.click(screen.getByText("Do I have to keep paying to keep my records?"));
    const a = screen.getByText(/free on every plan/);
    expect(a).toHaveTextContent(/nothing you've recorded is deleted/);
  });
});
