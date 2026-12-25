/**
 * Bid to List notices:
 *   BN.1 the licensed-brokerage line, and the affiliate disclosure when
 *        HomeGentic's broker owns another brokerage that may bid
 *   BN.2 the "opens soon" state while Bid to List is closed, for sellers and agents
 *   BN.3 the per-listing notice that an affiliated brokerage bid, never which bid
 */

import { render, screen, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";

const { mockAffiliateHasBid } = vi.hoisted(() => ({ mockAffiliateHasBid: vi.fn() }));
vi.mock("@/services/brokerage", () => ({
  brokerageService: { affiliateHasBid: mockAffiliateHasBid },
}));

import { BidToListDisclosure, BidToListClosed, AffiliateBidNotice } from "@/components/bidToList/BidToListNotices";

const INFO = {
  open: true,
  brokerageName: "HomeGentic, Inc.",
  brokerageLicense: "CQ1234567",
  brokerOfRecord: "Pat Broker",
  affiliatedBrokerages: [{ licenseNumber: "CQ2", name: "Lake Homes Realty" }],
};

beforeEach(() => vi.clearAllMocks());

describe("BN.1 disclosure", () => {
  it("names the licensed brokerage, its broker and the affiliated brokerage", () => {
    render(<BidToListDisclosure info={INFO} />);
    expect(
      screen.getByText(/HomeGentic, Inc\. is a licensed Florida real estate broker \(licence CQ1234567\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Its broker, Pat Broker, also owns Lake Homes Realty, which may bid on listings here\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/pays the same referral fee if it wins/)).toBeInTheDocument();
    expect(
      screen.getByText(/no one at HomeGentic or Lake Homes Realty can see a bid before the seller does/),
    ).toBeInTheDocument();
  });

  it("leaves out the affiliate sentences when there is none", () => {
    render(<BidToListDisclosure info={{ ...INFO, affiliatedBrokerages: [] }} />);
    expect(screen.getByText(/licensed Florida real estate broker/)).toBeInTheDocument();
    expect(screen.queryByText(/also owns/)).toBeNull();
  });

  it("says nothing before the licence is set", () => {
    const { container } = render(<BidToListDisclosure info={{ ...INFO, brokerageLicense: "" }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("BN.2 closed", () => {
  it("tells a seller Bid to List opens soon", () => {
    render(<BidToListClosed audience="seller" />);
    expect(screen.getByRole("heading", { name: /bid to list opens soon/i })).toBeInTheDocument();
    expect(screen.getByText(/finishing its Florida brokerage licence/i)).toBeInTheDocument();
  });

  it("points an agent to set up their brokerage meanwhile", () => {
    render(
      <MemoryRouter>
        <BidToListClosed audience="agent" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: /set up your brokerage/i })).toHaveAttribute("href", "/brokerage");
  });
});

describe("BN.3 affiliate bid notice", () => {
  it("shows when an affiliated brokerage has bid", async () => {
    mockAffiliateHasBid.mockResolvedValue(true);
    render(<AffiliateBidNotice requestId="BID_1" />);
    await waitFor(() =>
      expect(
        screen.getByText(/a brokerage affiliated with HomeGentic's broker has bid on this listing/i),
      ).toBeInTheDocument(),
    );
    expect(mockAffiliateHasBid).toHaveBeenCalledWith("BID_1");
  });

  it("shows nothing otherwise, or when the check fails", async () => {
    mockAffiliateHasBid.mockResolvedValue(false);
    const { container, unmount } = render(<AffiliateBidNotice requestId="BID_1" />);
    await waitFor(() => expect(mockAffiliateHasBid).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();
    mockAffiliateHasBid.mockRejectedValue(new Error("down"));
    const again = render(<AffiliateBidNotice requestId="BID_2" />);
    await waitFor(() => expect(mockAffiliateHasBid).toHaveBeenCalledWith("BID_2"));
    expect(again.container).toBeEmptyDOMElement();
  });
});
