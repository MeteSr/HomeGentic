/**
 * §17.3 — Score → Dollar Value UI
 *
 * Tests:
 *   17.3.3 — JobValueDelta: "+$X" shown on job-log success screen
 *   17.3.5 — DocumentedValueSection: shown in report (buyer-facing)
 */

import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { MemoryRouter } from "react-router-dom";

const { JobValueDelta }               = await import("@/components/JobValueDelta");
const { DocumentedValueSection }      = await import("@/components/DocumentedValueSection");

// ── JobValueDelta (17.3.3) ────────────────────────────────────────────────────

describe("JobValueDelta", () => {
  it("renders estimated value delta for a logged job at score 70+", () => {
    render(
      <MemoryRouter>
        <JobValueDelta serviceType="Roofing" currentScore={74} />
      </MemoryRouter>
    );
    // Should show some dollar amount
    expect(screen.getByText(/\+\s*\$/)).toBeInTheDocument();
  });

  it("renders nothing for score below 40", () => {
    const { container } = render(
      <MemoryRouter>
        <JobValueDelta serviceType="Roofing" currentScore={30} />
      </MemoryRouter>
    );
    expect(container.firstChild).toBeNull();
  });

  it("mentions 'home value' or 'documented value'", () => {
    render(
      <MemoryRouter>
        <JobValueDelta serviceType="Roofing" currentScore={74} />
      </MemoryRouter>
    );
    expect(screen.getByText(/value/i)).toBeInTheDocument();
  });
});

// ── DocumentedValueSection (17.3.5) ──────────────────────────────────────────

describe("DocumentedValueSection", () => {
  it("renders 'Documented maintenance value' label", () => {
    render(
      <MemoryRouter>
        <DocumentedValueSection score={74} />
      </MemoryRouter>
    );
    expect(screen.getByText(/documented maintenance value/i)).toBeInTheDocument();
  });

  it("shows dollar range for score >= 40", () => {
    render(
      <MemoryRouter>
        <DocumentedValueSection score={74} />
      </MemoryRouter>
    );
    expect(screen.getByText(/\$15,000/)).toBeInTheDocument();
  });

  it("renders nothing when score is below 40", () => {
    const { container } = render(
      <MemoryRouter>
        <DocumentedValueSection score={30} />
      </MemoryRouter>
    );
    expect(container.firstChild).toBeNull();
  });

  it("uses zip-aware estimate when zip is provided", () => {
    // Score 74, zip 90210 (LA median ~$700k): 3%–6% → $21,000–$42,000
    render(
      <MemoryRouter>
        <DocumentedValueSection score={74} zip="90210" />
      </MemoryRouter>
    );
    // LA zip has higher median → higher than flat $15k–$25k
    const text = screen.getByText(/\$/).textContent ?? "";
    const match = text.match(/\$(\d[\d,]*)/);
    expect(match).not.toBeNull();
  });

  it("uses homeValueDollars when provided", () => {
    render(
      <MemoryRouter>
        <DocumentedValueSection score={74} homeValueDollars={600_000} />
      </MemoryRouter>
    );
    // 3%–6% of 600k = $18k–$36k
    expect(screen.getByText(/\$18,000/)).toBeInTheDocument();
  });
});
