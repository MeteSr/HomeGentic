/**
 * The "Your options" card: the home simulator's comparison (compare_options)
 * shown under the assistant's answer, so the user sees the same figures the
 * assistant was allowed to say.
 *
 *  OC.1 names the system and horizon, every option's likely cost, range and breakdown chance
 *  OC.2 marks the best option and says why
 *  OC.3 shows how it was worked out, and that it's an estimate, not a quote
 *  OC.4 the best option's next step goes back to the assistant (which asks before saving)
 */
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { OptionsCard } from "@/components/dashboardV3/OptionsCard";
import type { OptionsComparison } from "@/services/compareOptions";

const opt = (over: Partial<OptionsComparison["options"][number]>) => ({
  label: "Wait",
  action: "wait" as const,
  likelyDollars: 2485,
  lowDollars: 150,
  highDollars: 4868,
  cashDollars: 3250,
  breakdownChancePct: 66,
  lifeLeftYears: 6.1,
  scorePoints: 0,
  best: false,
  ...over,
});

const COMPARISON: OptionsComparison = {
  propertyId: "home-1",
  system: "Water Heater",
  horizonYears: 5,
  best: "Replace now",
  bestAction: "replace",
  why: "Replace now has the lowest likely cost over 5 years: $1,055, against $2,485 for Wait, with a 4% chance of a breakdown.",
  ageAssumed: false,
  options: [
    opt({ label: "Repair for $350", action: "repair", likelyDollars: 2627, breakdownChancePct: 63, scorePoints: 2 }),
    opt({
      label: "Replace now",
      action: "replace",
      likelyDollars: 1055,
      lowDollars: 900,
      highDollars: 900,
      breakdownChancePct: 4,
      scorePoints: 3,
      best: true,
    }),
    opt({}),
  ],
  assumptions: [
    "Water Heater: 11 years old, rated for about 12 years here.",
    "An estimate from your system's age and typical costs, not a quote and not financial advice.",
  ],
};

describe("OptionsCard", () => {
  it("OC.1 is a labelled region with the system, horizon and every option", () => {
    render(<OptionsCard comparison={COMPARISON} onNextStep={vi.fn()} />);
    const card = screen.getByRole("region", { name: /Water Heater: your options over 5 years/ });
    const rows = within(card).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("Repair for $350")).toBeInTheDocument();
    expect(within(rows[0]).getByText("$2,627")).toBeInTheDocument();
    expect(within(rows[0]).getByText(/63% chance of a breakdown/)).toBeInTheDocument();
    expect(within(rows[2]).getByText(/\$150–\$4,868/)).toBeInTheDocument();
  });

  it("OC.1 shows score points only where there are some", () => {
    render(<OptionsCard comparison={COMPARISON} onNextStep={vi.fn()} />);
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[1]).getByText(/\+3 score/)).toBeInTheDocument();
    expect(within(rows[2]).queryByText(/score/)).toBeNull();
  });

  it("OC.1 shows one figure when the range is a single amount", () => {
    render(<OptionsCard comparison={COMPARISON} onNextStep={vi.fn()} />);
    expect(within(screen.getAllByRole("listitem")[1]).getByText(/8 in 10 futures: \$900$/)).toBeInTheDocument();
  });

  it("OC.2 marks the best option and gives the reason", () => {
    render(<OptionsCard comparison={COMPARISON} onNextStep={vi.fn()} />);
    const best = screen.getAllByRole("listitem")[1];
    expect(within(best).getByText("Best")).toBeInTheDocument();
    expect(screen.getByText(COMPARISON.why)).toBeInTheDocument();
  });

  it("OC.3 lists the assumptions and the estimate caveat", () => {
    render(<OptionsCard comparison={COMPARISON} onNextStep={vi.fn()} />);
    expect(screen.getByText("How this was worked out")).toBeInTheDocument();
    expect(screen.getByText(/not a quote and not financial advice/)).toBeInTheDocument();
  });

  it("OC.4 asks the assistant for quotes on the best option", () => {
    const onNextStep = vi.fn();
    render(<OptionsCard comparison={COMPARISON} onNextStep={onNextStep} />);
    fireEvent.click(screen.getByRole("button", { name: "Get quotes to replace it" }));
    expect(onNextStep).toHaveBeenCalledWith("Open a quote request to replace the water heater at my home [ID: home-1]");
  });

  it("OC.4 offers a check-in reminder when waiting is best", () => {
    const onNextStep = vi.fn();
    const waiting = {
      ...COMPARISON,
      best: "Wait",
      bestAction: "wait" as const,
      options: COMPARISON.options.map((o) => ({ ...o, best: o.label === "Wait" })),
    };
    render(<OptionsCard comparison={waiting} onNextStep={onNextStep} />);
    fireEvent.click(screen.getByRole("button", { name: "Schedule a check-up" }));
    expect(onNextStep).toHaveBeenCalledWith("Schedule a water heater check-up next year at my home [ID: home-1]");
  });
});
