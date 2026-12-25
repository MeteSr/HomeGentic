import React from "react";
import { Link } from "react-router-dom";
import { RouteHead } from "@/components/RouteHead";

const C = {
  blue:   "#2B34FF",
  yellow: "#FFD23F",
  yellowText: "#8A6D00",
  coral:  "#FF5C39",
  ink:    "#0B0D1A",
  paper:  "#FCFCFD",
  muted:  "#62677A",
  border: "#EDEEF2",
  white:  "#FFFFFF",
  blueFg: "#F3F4FF",
};
const F = {
  display: "'Bricolage Grotesque', 'Inter', sans-serif",
  body:    "'Hanken Grotesk', 'Inter', sans-serif",
  mono:    "'JetBrains Mono', monospace",
};

const EFFECTIVE_DATE = "December 25, 2026";

interface Section {
  id: string;
  title: string;
  body: React.ReactNode;
}

const SECTIONS: Section[] = [
  {
    id: "acceptance",
    title: "Acceptance of Terms",
    body: (
      <p>By creating a HomeGentic account or using any HomeGentic service, you agree to be bound by these Terms of Service ("Terms"). If you do not agree, do not use HomeGentic. These Terms form a binding agreement between you and HomeGentic, Inc. ("HomeGentic", "we", "us", "our"), a Florida corporation.</p>
    ),
  },
  {
    id: "eligibility",
    title: "Eligibility",
    body: (
      <>
        <p>You must be at least 18 years old and capable of entering a legally binding contract to use HomeGentic. By registering, you represent that you meet these requirements. HomeGentic is intended for use in the United States. We make no representation that the service is appropriate or available for use in other jurisdictions.</p>
      </>
    ),
  },
  {
    id: "accounts",
    title: "Accounts and Registration",
    body: (
      <>
        <p>HomeGentic uses Internet Identity for authentication — a decentralized, passwordless system operated by the DFINITY Foundation. You are responsible for maintaining the security of your device and any passkeys used to access your account.</p>
        <p>You may register as a Homeowner, Contractor, or Realtor. You agree to provide accurate information and to update it as necessary. You may not create accounts for others without their express consent or operate multiple accounts to circumvent tier limits.</p>
      </>
    ),
  },
  {
    id: "acceptable-use",
    title: "Acceptable Use",
    body: (
      <>
        <p>You agree to use HomeGentic only for its intended purpose: managing residential property records, maintenance history, contractor relationships, and home transactions. You agree not to:</p>
        <ul>
          <li>Scrape, crawl, or systematically extract data from HomeGentic by automated means.</li>
          <li>Use HomeGentic to store or transmit illegal content, or content that infringes third-party intellectual property rights.</li>
          <li>Attempt to gain unauthorized access to any canister, system, or account.</li>
          <li>Interfere with or disrupt the integrity or performance of the service.</li>
          <li>Upload content that is false, misleading, defamatory, or fraudulent — including fraudulent property records or job completions.</li>
          <li>Use HomeGentic for any commercial purpose not expressly permitted, including reselling access or data.</li>
        </ul>
        <p>We reserve the right to suspend or terminate accounts that violate these rules.</p>
      </>
    ),
  },
  {
    id: "subscriptions",
    title: "Subscriptions and Billing",
    body: (
      <>
        <p>HomeGentic offers the following subscription tiers:</p>
        <ul>
          <li><strong>Pro</strong> — 20 properties, 30 photos per job, up to 20 new quote requests a day. $59/year.</li>
          <li><strong>ContractorPro</strong> — Unlimited properties, 50 photos per job, up to 20 new quote requests a day. $40/month.</li>
        </ul>
        <p><strong>Auto-renewal.</strong> Paid subscriptions renew automatically at the end of each billing period (monthly or annual, depending on plan) unless cancelled before the renewal date.</p>
        <p><strong>Cancellation.</strong> You may cancel at any time from your Settings page. Cancellation takes effect at the end of the current paid period. Access to paid features continues through that date.</p>
        <p><strong>Refund policy.</strong> All subscription fees are non-refundable. Because access continues through the end of the paid period, we do not issue partial-period refunds. If you believe you were charged in error, contact us at <a href="mailto:billing@homegentic.app" style={{ color: C.blue }}>billing@homegentic.app</a> within 30 days.</p>
        <p><strong>Price changes.</strong> We may change subscription prices on 30 days' notice. Continued use after a price change constitutes acceptance of the new price.</p>
      </>
    ),
  },
  {
    id: "referral-fee",
    title: "Contractor Referral Fee (Contractor Free)",
    body: (
      <>
        <p>Contractors without a ContractorPro subscription pay a referral fee on work they win through HomeGentic: <strong>3% of the bid amount, or $20, whichever is greater</strong>. ContractorPro subscribers pay no referral fee. The plan you are on when you send a bid decides whether that bid carries the fee.</p>
        <p><strong>Card on file.</strong> Before your first bid you must save a payment card with our payment processor, Stripe. Saving the card is when you agree to this section, and you authorize HomeGentic to charge that card for the fees below without asking each time.</p>
        <p><strong>When a fee is charged.</strong></p>
        <ul>
          <li>When a homeowner accepts your bid and the job is later verified by both of you in HomeGentic, the fee on that bid is charged once the job is verified.</li>
          <li>If the job is never verified, the fee is charged 60 days after the homeowner accepted your bid, unless HomeGentic waives it (for example, because the job was cancelled).</li>
          <li>If you send a homeowner a bid through HomeGentic and, within 6 months, a job you did for the same home in the same trade is verified in HomeGentic without that bid being accepted, the fee on your bid is charged when the job is verified. We treat that job as one HomeGentic referred to you.</li>
        </ul>
        <p><strong>Large fees.</strong> A fee over $1,500 is not charged to your card. We email you an invoice payable within 30 days instead, so you can check it first, and the rule below about unpaid invoices applies to it.</p>
        <p><strong>Declined cards.</strong> If a charge is declined we email you an invoice payable within 30 days. While a fee is more than 30 days past that, you cannot send new bids.</p>
        <p><strong>Disputes and waivers.</strong> If you think a fee is wrong, contact <a href="mailto:billing@homegentic.app" style={{ color: C.blue }}>billing@homegentic.app</a>. We can waive a fee that has not been paid; your fee history shows each fee's status and the reason it was charged.</p>
      </>
    ),
  },
  {
    id: "bid-to-list",
    title: "Bid to List (Sellers, Agents and Brokerages)",
    body: (
      <>
        <p><strong>Who runs it.</strong> Bid to List is run by HomeGentic, Inc. as a licensed Florida real estate broker. Its licence number and its broker of record are shown on the Bid to List pages. Bid to List is open only while that licence is in place.</p>
        <p><strong>Sellers.</strong> Bid to List is free for sellers. Up to five licensed agents bid for your listing without knowing whose home it is. You choose the agent, or none; HomeGentic recommends no agent and does not represent you. Your listing agreement is with the agent's brokerage, not with HomeGentic.</p>
        <p><strong>Sealed bids.</strong> No agent sees another agent's bid. The seller sees bid terms only once three bids are in or the bidding window closes, and sees bids as letters, not names, until the referral fee is paid. No one at HomeGentic can see a bid's terms before the seller does.</p>
        <p><strong>Agents bid through their brokerage.</strong> An agent can bid only as an agent of a brokerage that its broker has signed up on HomeGentic and whose licence HomeGentic has checked, and only once that broker has approved the agent. The broker who signs a brokerage up agrees to this section for the brokerage, as its referral agreement with HomeGentic, Inc.</p>
        <p><strong>Referral fee.</strong> When a seller chooses a bid, the chosen agent's brokerage owes HomeGentic, Inc. the referral fee shown on the Bid to List pages at that time. It is owed broker to broker: the brokerage pays it, by card through our payment processor, Stripe, and the agent never pays it personally. The seller's address and email, and the agent's details, are released to each other once it is paid. Nothing is charged to bid.</p>
        <p><strong>Refunds.</strong> If the seller and the agent don't sign a listing agreement within 30 days after their details are released, the broker can ask for a refund at <a href="mailto:billing@homegentic.app" style={{ color: C.blue }}>billing@homegentic.app</a> and we refund the fee in full. A payment that arrives after the seller cancelled or chose another bid is refunded automatically.</p>
        <p><strong>Affiliated brokerages.</strong> HomeGentic's broker of record may also own another brokerage, which may bid on Bid to List. Any such brokerage is named on the Bid to List pages. It bids on the same terms as every other agent and pays the same referral fee if it wins, and a listing on which it has bid says so, without saying which bid is its.</p>
      </>
    ),
  },
  {
    id: "contractor-agents",
    title: "AI Agents Acting for Contractors",
    body: (
      <>
        <p>A verified contractor may link an AI agent (for example an AI receptionist, a bot their office runs, or a connection from their business software) so that it can act for their business in HomeGentic. "Verified" means HomeGentic verified the business, or the Florida DBPR licence record shows the licence active under the business's name. It confirms who controls the agent; it is <strong>not an endorsement</strong> of the agent, its answers or the contractor's work.</p>
        <p><strong>If you are a contractor:</strong></p>
        <ul>
          <li>An agent acts only with the permissions you choose: seeing your leads and quotes, offering visit times, and sending quotes up to the largest amount you set. Each agent key lasts up to 90 days, and you can revoke it at any time in Settings. Revoking takes effect immediately.</li>
          <li><strong>You are responsible for everything your agent sends</strong> as if you had sent it yourself. Quotes it sends are real bids from you, on the same terms as your own, including the referral fee in the section above.</li>
          <li>You must keep the agent's key secure and revoke it if it may have been exposed. Your agent must follow these Terms, including Acceptable Use.</li>
          <li>Anyone can check an agent's key on HomeGentic's public check page (/verify-agent) or directly on the Internet Computer. While the key is live they see your business name, how HomeGentic verified you (including your licence number, if that's how), the agent's name, its web address if you connected one, what it may do and when its key expires, but not your quote limit.</li>
        </ul>
        <p><strong>What an agent can't do.</strong> An agent cannot accept work, sign jobs, take or make payments, leave reviews, change your profile or licence details, or add other agents. Those stay with you.</p>
        <p><strong>If you are a homeowner:</strong> quotes and visit times a contractor's agent sends are labelled as sent by that contractor's assistant, and you still decide whether to accept a quote or book a time. You can turn off offers from contractors' assistants in Settings, Privacy; contractors can then still contact you through HomeGentic themselves.</p>
        <p><strong>Asking a contractor's agent.</strong> If a contractor has connected its own agent, HomeGentic's assistant can ask it about open times or a rough price, but only after you approve what is sent: the service type, your ZIP code, a description and the times that suit you, never your name or street address. The answer comes from the contractor's business, not from HomeGentic. A price it gives is that contractor's estimate, not a quote or a bid, and times it offers aren't booked until you book them in the app. Once you have accepted that contractor's quote, the assistant can also ask the agent to offer visit times on it, sending only the quote, your preferred times and any note you approve; you then book one of the offered times in the app.</p>
        <p>HomeGentic may suspend or revoke any agent that appears to be misused, impersonates a business, or breaks these Terms.</p>
      </>
    ),
  },
  {
    id: "user-content",
    title: "Your Content",
    body: (
      <>
        <p>You retain ownership of property records, photos, job logs, and other content you upload to HomeGentic ("Your Content"). By uploading content, you grant HomeGentic a limited, non-exclusive license to store, display, and process Your Content solely to provide the service to you.</p>
        <p>You represent that you have the right to upload Your Content and that it does not violate any law or third-party rights. You are solely responsible for the accuracy of property records and maintenance histories you create.</p>
        <p>Your Content is stored in HomeGentic's canisters on the Internet Computer. You can export it at any time, and deleting your account removes it, except for the records described in our <Link to="/privacy#data-retention" style={{ color: C.blue }}>Privacy Policy</Link>.</p>
      </>
    ),
  },
  {
    id: "ai-disclaimer",
    title: "AI-Generated Content and Recommendations",
    body: (
      <>
        <p>HomeGentic's voice agent, HomeGentic Score, predictive maintenance suggestions, and market intelligence features are powered by artificial intelligence. <strong>These outputs are informational only and do not constitute legal, financial, engineering, or professional advice.</strong></p>
        <p>You should not rely solely on AI-generated recommendations for decisions involving significant financial expenditure, safety-critical repairs, or legal obligations. HomeGentic is not liable for decisions made based on AI-generated content.</p>
      </>
    ),
  },
  {
    id: "intellectual-property",
    title: "Intellectual Property",
    body: (
      <p>HomeGentic and its logos, design, software, and content (excluding Your Content) are owned by HomeGentic, Inc. and protected by US and international intellectual property laws. You may not copy, modify, distribute, or create derivative works from HomeGentic's software or content without our written permission.</p>
    ),
  },
  {
    id: "dmca",
    title: "DMCA / Copyright Agent",
    body: (
      <>
        <p>If you believe content on HomeGentic infringes your copyright, you may submit a takedown notice to our designated DMCA agent:</p>
        <p style={{ fontFamily: F.mono, fontSize: "0.8rem", lineHeight: 1.8 }}>
          HomeGentic, Inc. — DMCA Agent<br />
          <a href="mailto:dmca@homegentic.app" style={{ color: C.blue }}>dmca@homegentic.app</a>
        </p>
        <p>Your notice must include: (1) identification of the copyrighted work; (2) identification of the allegedly infringing material and its location; (3) your contact information; (4) a statement of good faith belief; (5) a statement of accuracy under penalty of perjury; and (6) your signature.</p>
      </>
    ),
  },
  {
    id: "disclaimers",
    title: "Disclaimers",
    body: (
      <>
        <p>HOMEGENTIC IS PROVIDED "AS IS" WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, OR NON-INFRINGEMENT. WE DO NOT WARRANT THAT THE SERVICE WILL BE UNINTERRUPTED, ERROR-FREE, OR THAT DEFECTS WILL BE CORRECTED.</p>
        <p>HOMEGENTIC DOES NOT GUARANTEE THE ACCURACY, COMPLETENESS, OR TIMELINESS OF ANY PROPERTY DATA, MARKET ESTIMATES, OR CONTRACTOR INFORMATION ON THE PLATFORM.</p>
      </>
    ),
  },
  {
    id: "limitation-of-liability",
    title: "Limitation of Liability",
    body: (
      <p>TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, HOMEGENTIC AND ITS OFFICERS, DIRECTORS, EMPLOYEES, AND AGENTS SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, INCLUDING LOSS OF PROFITS, DATA, OR GOODWILL, ARISING OUT OF OR IN CONNECTION WITH THESE TERMS OR YOUR USE OF THE SERVICE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGES. IN NO EVENT SHALL HOMEGENTIC'S TOTAL LIABILITY TO YOU EXCEED THE GREATER OF (A) THE AMOUNT YOU PAID TO HOMEGENTIC IN THE 12 MONTHS PRECEDING THE CLAIM, OR (B) $100 USD.</p>
    ),
  },
  {
    id: "indemnification",
    title: "Indemnification",
    body: (
      <p>You agree to indemnify, defend, and hold harmless HomeGentic, Inc. and its officers, directors, employees, and agents from and against any claims, liabilities, damages, losses, and expenses (including reasonable attorneys' fees) arising out of or in any way connected with your use of the service, Your Content, or your violation of these Terms.</p>
    ),
  },
  {
    id: "governing-law",
    title: "Governing Law and Dispute Resolution",
    body: (
      <>
        <p>These Terms are governed by and construed in accordance with the laws of the State of Florida, without regard to its conflict of law principles. You consent to the exclusive jurisdiction of the state and federal courts located in Florida for any dispute arising under these Terms.</p>
        <p>Before filing any legal action, you agree to first contact us at <a href="mailto:legal@homegentic.app" style={{ color: C.blue }}>legal@homegentic.app</a> and attempt to resolve the dispute informally for at least 30 days.</p>
      </>
    ),
  },
  {
    id: "shutdown",
    title: "If HomeGentic Shuts Down",
    body: (
      <>
        <p>If we decide to stop operating HomeGentic, we will email the address on your account at least 90 days before we stop accepting new records. From that date the service will be read-only, and you will be able to sign in, view and export Your Content for at least 12 months.</p>
        <p>Signed copies of reports you exported stay checkable after that, because checking one needs only the public key it contains (see <Link to="/verify-record" style={{ color: C.blue }}>Verify a record</Link>).</p>
        <p>This section does not apply when we close a single account under the Termination section below.</p>
      </>
    ),
  },
  {
    id: "termination",
    title: "Termination",
    body: (
      <p>We may suspend or terminate your account at any time for violation of these Terms, at our sole discretion, with or without notice. Upon termination, your right to use the service ceases immediately. Provisions that by their nature should survive termination (including intellectual property, disclaimers, limitation of liability, and governing law) will survive.</p>
    ),
  },
  {
    id: "changes",
    title: "Changes to These Terms",
    body: (
      <p>We may update these Terms from time to time. We will notify you of material changes by updating the "Effective date" above and, where appropriate, by email. Continued use of HomeGentic after changes become effective constitutes your acceptance of the revised Terms.</p>
    ),
  },
  {
    id: "contact",
    title: "Contact Us",
    body: (
      <p>HomeGentic, Inc. · <a href="mailto:legal@homegentic.app" style={{ color: C.blue }}>legal@homegentic.app</a> · For support inquiries, visit our <Link to="/support" style={{ color: C.blue }}>Support page</Link>. For privacy questions, see our <Link to="/privacy" style={{ color: C.blue }}>Privacy Policy</Link>.</p>
    ),
  },
];

export default function TermsOfServicePage() {
  return (
    <>
      <RouteHead path="/terms" />

      <div style={{ minHeight: "100vh", background: C.paper, fontFamily: F.body }}>

        {/* Nav */}
        <header style={{ borderBottom: `1px solid ${C.border}`, position: "sticky", top: 0, background: C.paper, zIndex: 50 }}>
          <div style={{ maxWidth: "80rem", margin: "0 auto", padding: "0 1.5rem", display: "flex", alignItems: "center", justifyContent: "space-between", height: "3.5rem" }}>
            <Link to="/" style={{ textDecoration: "none", fontFamily: F.display, fontWeight: 800, fontSize: "1.1rem", letterSpacing: "-0.5px", color: C.ink }}>
              Home<span style={{ color: C.yellowText }}>Gentic</span>
            </Link>
            <nav style={{ display: "flex", gap: "1.5rem", alignItems: "center" }}>
              <Link to="/pricing" style={{ textDecoration: "none", fontFamily: F.mono, fontSize: "0.7rem", letterSpacing: "0.12em", textTransform: "uppercase" as const, color: C.muted }}>PRICING</Link>
              <Link to="/support" style={{ textDecoration: "none", fontFamily: F.mono, fontSize: "0.7rem", letterSpacing: "0.12em", textTransform: "uppercase" as const, color: C.muted }}>SUPPORT</Link>
            </nav>
          </div>
        </header>

        <div style={{ maxWidth: "52rem", margin: "0 auto", padding: "4rem 1.5rem 6rem" }}>

          {/* Header */}
          <div style={{ marginBottom: "3rem", paddingBottom: "2rem", borderBottom: `1px solid ${C.border}` }}>
            <div style={{
              display: "inline-flex", alignItems: "center",
              background: C.blueFg, color: C.blue,
              padding: "5px 16px", borderRadius: 100,
              fontSize: "0.65rem", fontWeight: 700, fontFamily: F.mono,
              letterSpacing: "0.12em", textTransform: "uppercase" as const,
              marginBottom: "1.25rem", border: `1px solid ${C.border}`,
            }}>
              LEGAL
            </div>
            <h1 style={{ fontFamily: F.display, fontWeight: 800, fontSize: "clamp(2rem, 4vw, 2.75rem)", lineHeight: 1.05, color: C.ink, marginBottom: "0.75rem" }}>
              Terms of Service
            </h1>
            <p style={{ fontFamily: F.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase" as const, color: C.muted }}>
              Effective date: {EFFECTIVE_DATE}
            </p>
          </div>

          {/* Table of contents */}
          <nav aria-label="Table of contents" style={{ background: C.blueFg, padding: "1.25rem 1.5rem", borderRadius: 18, marginBottom: "3rem", border: `1px solid ${C.border}` }}>
            <p style={{ fontFamily: F.mono, fontSize: "0.65rem", letterSpacing: "0.12em", textTransform: "uppercase" as const, color: C.blue, marginBottom: "0.75rem", fontWeight: 700 }}>CONTENTS</p>
            <ol style={{ margin: 0, padding: "0 0 0 1.25rem", display: "flex", flexDirection: "column", gap: "0.35rem" }}>
              {SECTIONS.map((s, i) => (
                <li key={s.id}>
                  <a href={`#${s.id}`} style={{ fontFamily: F.body, fontSize: "0.875rem", color: C.ink, textDecoration: "none", fontWeight: 500 }}>
                    {i + 1}. {s.title}
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          {/* Sections */}
          <div style={{ display: "flex", flexDirection: "column", gap: "2.5rem" }}>
            {SECTIONS.map((section, i) => (
              <section key={section.id} id={section.id}>
                <h2 style={{ fontFamily: F.display, fontWeight: 800, fontSize: "1.25rem", color: C.ink, marginBottom: "1rem", display: "flex", alignItems: "baseline", gap: "0.5rem" }}>
                  <span style={{ fontFamily: F.mono, fontSize: "0.65rem", color: C.blue, letterSpacing: "0.12em" }}>{String(i + 1).padStart(2, "0")}</span>
                  {section.title}
                </h2>
                <div style={{ fontFamily: F.body, fontSize: "0.9375rem", lineHeight: 1.75, color: C.muted, fontWeight: 400, display: "flex", flexDirection: "column", gap: "0.875rem" }}>
                  {section.body}
                </div>
                {i < SECTIONS.length - 1 && (
                  <div style={{ marginTop: "2.5rem", borderBottom: `1px solid ${C.border}` }} />
                )}
              </section>
            ))}
          </div>
        </div>

        {/* Footer */}
        <footer style={{ background: C.ink, padding: "32px 1.5rem", fontFamily: F.body }}>
          <div style={{ maxWidth: "52rem", margin: "0 auto", display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "1rem" }}>
            <span style={{ fontSize: 13, color: "rgba(255,255,255,0.5)" }}>
              © {new Date().getFullYear()} HomeGentic
            </span>
            <div style={{ display: "flex", gap: 24 }}>
              {[["Security", "/privacy#security"], ["Privacy", "/privacy"], ["Terms", "/terms"], ["Contact", "/support"]].map(([label, href]) => (
                <Link key={label} to={href} style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", textDecoration: "none" }}>
                  {label}
                </Link>
              ))}
            </div>
          </div>
        </footer>
      </div>
    </>
  );
}
