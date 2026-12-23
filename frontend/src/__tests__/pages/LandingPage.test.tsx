/**
 * LandingPage — mostly static marketing content; the real interactive
 * logic worth locking down is the DualSignatureSection demo:
 *   - status progresses IN PROGRESS -> SIGNED -> VERIFIED as steps advance
 *     to signAt/sealAt for the active path
 *   - toggling "without the contractor signature" flips a sealed record
 *     from VERIFIED to UNVERIFIED
 *   - switching the path tab resets step and the skip-contractor toggle
 *   - nav/CTA buttons navigate to the expected routes
 */

import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import LandingPage from "@/pages/LandingPage";

const { mockNavigate } = vi.hoisted(() => ({ mockNavigate: vi.fn() }));
vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return { ...actual, useNavigate: () => mockNavigate };
});

function renderPage() {
  return render(<MemoryRouter><LandingPage /></MemoryRouter>);
}

// The status badge shares text ("VERIFIED") with static demo content
// elsewhere on the page, so scope queries to the job-card container that
// also holds the always-present "Water heater replacement" title.
function statusCard() {
  return screen.getByText("Water heater replacement").closest("div")!.parentElement!.parentElement!;
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("LandingPage — dual signature demo", () => {
  it("starts at IN PROGRESS and advances to SIGNED then VERIFIED as steps advance", () => {
    renderPage();
    expect(within(statusCard()).getByText("IN PROGRESS")).toBeInTheDocument();

    // Path 0 ("Requested in HomeGentic") has 5 steps: signAt=3, sealAt=4
    fireEvent.click(screen.getByText("Next step →")); // step 1
    fireEvent.click(screen.getByText("Next step →")); // step 2
    fireEvent.click(screen.getByText("Next step →")); // step 3 -> signed
    expect(within(statusCard()).getByText("SIGNED")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Next step →")); // step 4 -> sealed
    expect(within(statusCard()).getByText("VERIFIED")).toBeInTheDocument();
  });

  it("flips VERIFIED to UNVERIFIED when the contractor signature is toggled off", () => {
    renderPage();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByText("Next step →"));
    expect(within(statusCard()).getByText("VERIFIED")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Show it without the contractor signature"));
    expect(within(statusCard()).getByText("UNVERIFIED")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Show it with the contractor signature"));
    expect(within(statusCard()).getByText("VERIFIED")).toBeInTheDocument();
  });

  it("switching the path tab resets to step 0 (IN PROGRESS)", () => {
    renderPage();
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByText("Next step →"));
    expect(within(statusCard()).getByText("VERIFIED")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Work already done"));
    expect(within(statusCard()).getByText("IN PROGRESS")).toBeInTheDocument();
  });
});

// Crawlers follow only real links, so every way off the page is an <a href>.
describe("LandingPage — navigation", () => {
  const link = (name: string | RegExp, i = 0) => screen.getAllByRole("link", { name })[i];

  it.each([
    ["Start free", "/login"],
    ["Log in", "/login"],
    ["Start your record", "/login"],
    ["Get started", "/login"],
    ["Contractors", "/for-pros"],
    ["For contractors", "/for-pros"],
    ["See a sample report", "/sample-report"],
    ["Talk to us", "/support"],
    ["Try Demo", "/demo"],
    ["Privacy", "/privacy"],
    ["Terms", "/terms"],
    ["Contact", "/support"],
  ])("'%s' is a link to %s", (name, href) => {
    renderPage();
    expect(link(name)).toHaveAttribute("href", href);
  });

  it("every plan card's button is a sign-up link", () => {
    renderPage();
    const pricing = document.getElementById("hg-pricing")!;
    const links = within(pricing).getAllByRole("link");
    expect(links.length).toBeGreaterThan(0);
    for (const a of links) expect(a).toHaveAttribute("href", "/login");
  });

  it("chooses the Homeowner role for the register page when a sign-up link is clicked", () => {
    sessionStorage.clear();
    renderPage();
    fireEvent.click(link("Start free"));
    expect(sessionStorage.getItem("signupRole")).toBe("Homeowner");
  });

  it("in-page links point at their section and scroll to it smoothly", () => {
    renderPage();
    const pricing = link("Pricing");
    expect(pricing).toHaveAttribute("href", "#hg-pricing");
    expect(link("The record")).toHaveAttribute("href", "#hg-how");
    expect(link("The score")).toHaveAttribute("href", "#hg-score");
    fireEvent.click(pricing);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it("leaves no navigation on onClick-only buttons", () => {
    renderPage();
    fireEvent.click(link("Contractors"));
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe("LandingPage — footer", () => {
  // The footer used to say "Nashville, TN", left over from the mockup. The
  // company is HomeGentic, Inc. (a Florida corporation, per the Terms) and
  // has no office in Nashville, so the footer names no city.
  it("shows the legal name and current year, and no made-up location", () => {
    renderPage();
    const year = new Date().getFullYear();
    expect(screen.getByText(`© ${year} HomeGentic, Inc.`)).toBeInTheDocument();
    expect(screen.queryByText(/Nashville/)).not.toBeInTheDocument();
  });
});

// Positioning against "just use a general AI" (2026-12-17). Copy must match
// what the app does: signed jobs, the closing handoff, the Monday email, and
// quotes → booking → payment.
describe("LandingPage — more than a chatbot", () => {
  it("shows the section with its headline and three cards", () => {
    renderPage();
    expect(screen.getByText("MORE THAN A CHATBOT")).toBeInTheDocument();
    expect(screen.getByText("A chatbot remembers. HomeGentic proves it.")).toBeInTheDocument();
    expect(screen.getByText(/Any AI can read your receipts back to you/)).toBeInTheDocument();
    for (const title of ["Signed by both sides", "Hands over at closing", "Speaks up first"]) {
      expect(screen.getByText(title)).toBeInTheDocument();
    }
    expect(screen.getByText(/Your buyer claims it into their own account/)).toBeInTheDocument();
    expect(screen.getByText(/request quotes, book the visit and pay/)).toBeInTheDocument();
  });

  it("hero says jobs lock once both sign and can go to the buyer", () => {
    renderPage();
    expect(
      screen.getByText(/signed by the contractor who did the work, locked once you both sign, and ready to hand to your buyer/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/stored where nobody can edit it/)).not.toBeInTheDocument();
  });

  it("never claims to beat ChatGPT or promises savings", () => {
    const { container } = renderPage();
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/smarter than/i);
    expect(text).not.toMatch(/you save/i);
  });
});

// The voice demo types itself out on a timer loop. With "reduce motion" on
// (WCAG 2.2.2, and the visual snapshots) it shows the finished exchange and
// stays still, so the page has one stable height.
describe("LandingPage — voice demo under reduced motion", () => {
  function stubReducedMotion(reduce: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduce && query.includes("prefers-reduced-motion"),
      media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
  }

  it("shows the finished question, answer and booking straight away and runs no timers", () => {
    stubReducedMotion(true);
    vi.useFakeTimers();
    try {
      renderPage();
      expect(screen.getByText(/Three things\. Gutter cleaning is due in four days/)).toBeInTheDocument();
      expect(screen.getByText("Booked for Aug 21, and logged as a verified job.")).toBeInTheDocument();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("still animates when motion is allowed", () => {
    stubReducedMotion(false);
    try {
      renderPage();
      expect(screen.queryByText(/Three things\. Gutter cleaning is due in four days/)).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("LandingPage — what happens to your records", () => {
  it("footer says reports can be checked without us and what happens if we shut down", () => {
    renderPage();
    const line = screen.getByText(/Records are stored on the Internet Computer Protocol/);
    expect(line).toHaveTextContent(/anyone can check them, even without us/);
    expect(line).toHaveTextContent(/90 days' notice and a year to take your records with you/);
  });
});
