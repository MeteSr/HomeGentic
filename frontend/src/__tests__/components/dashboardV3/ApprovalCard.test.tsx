/**
 * The approval card for one change the assistant wants to make (ease-of-use
 * audit 2026-12-16, E3). It replaces the browser pop-up: plain fields, a note
 * on what happens, Approve and Cancel, and how to answer by voice.
 *
 *  AC.1 shows the title, every field, the note and any warning
 *  AC.2 Approve and Cancel call back
 *  AC.3 says how to answer: yes/no for everyday changes, a tap for tap-only ones
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { ApprovalCard } from "@/components/dashboardV3/ApprovalCard";
import type { PendingApproval } from "@/hooks/useVoiceAgent";

const room: PendingApproval = {
  tool: "add_room",
  title: "Add a room",
  note: "Adds the room to your home's record.",
  fields: [
    { label: "Home", value: "12 Oak St" },
    { label: "Room", value: "Office" },
  ],
  tapOnly: false,
};

describe("ApprovalCard", () => {
  it("AC.1 shows the title, fields and note as a labelled region", () => {
    render(<ApprovalCard approval={room} canSpeak={false} onApprove={vi.fn()} onDecline={vi.fn()} />);
    const card = screen.getByRole("region", { name: "Add a room" });
    expect(card).toBeInTheDocument();
    expect(screen.getByText("Home")).toBeInTheDocument();
    expect(screen.getByText("12 Oak St")).toBeInTheDocument();
    expect(screen.getByText("Office")).toBeInTheDocument();
    expect(screen.getByText("Adds the room to your home's record.")).toBeInTheDocument();
  });

  it("AC.1 shows a warning when there is one", () => {
    render(
      <ApprovalCard
        approval={{ ...room, warning: "This change names a home that isn't one of your homes." }}
        canSpeak={false}
        onApprove={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/isn't one of your homes/);
  });

  it("AC.2 Approve and Cancel call back", () => {
    const onApprove = vi.fn();
    const onDecline = vi.fn();
    render(<ApprovalCard approval={room} canSpeak={false} onApprove={onApprove} onDecline={onDecline} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("AC.3 an everyday change can be answered by typing or saying yes or no", () => {
    const { rerender } = render(
      <ApprovalCard approval={room} canSpeak={false} onApprove={vi.fn()} onDecline={vi.fn()} />,
    );
    expect(screen.getByText(/Or type yes or no\./)).toBeInTheDocument();
    rerender(<ApprovalCard approval={room} canSpeak onApprove={vi.fn()} onDecline={vi.fn()} />);
    expect(screen.getByText(/Or say or type yes or no\./)).toBeInTheDocument();
  });

  it("AC.3 a tap-only change says it needs a tap", () => {
    render(
      <ApprovalCard
        approval={{ ...room, tool: "accept_bid", title: "Accept a contractor's bid", tapOnly: true }}
        canSpeak
        onApprove={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.getByText(/needs a tap on Approve/)).toBeInTheDocument();
    expect(screen.queryByText(/yes or no/)).toBeNull();
  });
});
