/**
 * BrokeragePage — /brokerage
 *
 * Bid to List referral fees are paid broker to broker: when a seller chooses
 * an agent's bid, the agent's brokerage owes HomeGentic, Inc. (a licensed
 * brokerage) the referral fee. Here a broker signs their brokerage up,
 * accepting the referral agreement, approves the agents who join it, and pays
 * the fees it owes. An agent joins their brokerage by its licence number.
 */

import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/Button";
import {
  brokerageService,
  type Brokerage,
  type BrokerageAgent,
  type BrokerageInput,
  type Membership,
} from "@/services/brokerage";
import { listingService } from "@/services/listing";
import type { FeeRecord } from "@/services/fee";
import { errorMessage } from "@/services/candid";
import { formatCents } from "@/utils/format";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";
import toast from "react-hot-toast";

const UI = V2_COLORS;

const card: React.CSSProperties = {
  border: `1.5px solid ${UI.border}`,
  borderRadius: V2_RADIUS.card,
  padding: 20,
  background: UI.paper,
  display: "flex",
  flexDirection: "column",
  gap: 12,
};
const h2: React.CSSProperties = {
  fontFamily: V2_FONTS.display,
  fontWeight: 700,
  fontSize: "1.05rem",
  color: UI.ink,
  margin: 0,
};
const body: React.CSSProperties = { fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: UI.muted2, margin: 0 };
const labelStyle: React.CSSProperties = {
  fontFamily: V2_FONTS.mono,
  fontSize: "0.68rem",
  fontWeight: 600,
  letterSpacing: "0.08em",
  color: UI.muted,
  textTransform: "uppercase",
};
const inputStyle: React.CSSProperties = {
  width: "100%",
  border: `1.5px solid ${UI.border}`,
  borderRadius: V2_RADIUS.input,
  padding: "10px 14px",
  fontFamily: V2_FONTS.body,
  fontSize: "0.875rem",
  boxSizing: "border-box",
  marginTop: 6,
};
const alertStyle: React.CSSProperties = {
  fontFamily: V2_FONTS.body,
  fontSize: "0.85rem",
  color: UI.coralText,
  margin: 0,
};

const EMPTY_FORM: BrokerageInput = {
  name: "",
  licenseNumber: "",
  brokerName: "",
  brokerLicenseNumber: "",
  billingEmail: "",
};

function Field({
  label,
  value,
  onChange,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
}) {
  return (
    <label style={{ display: "block" }}>
      <div style={labelStyle}>{label}</div>
      <input required type={type} style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function JoinCard({ onJoined }: { onJoined: (m: Membership, name: string) => void }) {
  const [licence, setLicence] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function join(e: React.FormEvent) {
    e.preventDefault();
    const n = licence.trim();
    setBusy(true);
    setError("");
    try {
      const b = await brokerageService.getBrokerage(n);
      if (!b) {
        setError("No brokerage with that licence number has signed up yet. Ask your broker to sign it up below.");
        return;
      }
      onJoined(await brokerageService.joinBrokerage(n), b.name);
    } catch (err) {
      setError(errorMessage(err, "Couldn't ask to join. Add your agent details on Get verified first."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={join} style={card}>
      <h2 style={h2}>Join your brokerage</h2>
      <p style={body}>
        You bid on Bid to List through your brokerage: if a seller chooses you, your brokerage pays the referral fee.
        Enter its licence number and your broker approves you.
      </p>
      <label style={{ display: "block" }}>
        <div style={labelStyle}>Brokerage licence number</div>
        <input required style={inputStyle} value={licence} onChange={(e) => setLicence(e.target.value)} />
      </label>
      {error && (
        <p role="alert" style={alertStyle}>
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" loading={busy}>
        Ask to join
      </Button>
    </form>
  );
}

function SignUpCard({ onSignedUp }: { onSignedUp: (b: Brokerage) => void }) {
  const [form, setForm] = useState<BrokerageInput>(EMPTY_FORM);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof BrokerageInput) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!accepted) return;
    setBusy(true);
    try {
      onSignedUp(await brokerageService.registerBrokerage(form));
      toast.success("Brokerage signed up. HomeGentic checks the licence next.");
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't sign the brokerage up"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} style={card}>
      <h2 style={h2}>Sign up your brokerage</h2>
      <p style={body}>
        For brokers. First{" "}
        <Link to="/agents/verify" style={{ color: UI.blue, fontWeight: 600 }}>
          get verified as an agent
        </Link>{" "}
        under your own broker licence, then sign up here with that licence number. Your agents can join once it's
        signed up, and HomeGentic checks its licence with the state.
      </p>
      <Field label="Brokerage name" value={form.name} onChange={set("name")} />
      <Field label="Brokerage licence (CQ or BK number)" value={form.licenseNumber} onChange={set("licenseNumber")} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="Broker's name" value={form.brokerName} onChange={set("brokerName")} />
        <Field label="Broker's licence number" value={form.brokerLicenseNumber} onChange={set("brokerLicenseNumber")} />
      </div>
      <Field label="Billing email" type="email" value={form.billingEmail} onChange={set("billingEmail")} />
      <label
        style={{
          display: "flex",
          gap: 10,
          alignItems: "flex-start",
          fontFamily: V2_FONTS.body,
          fontSize: "0.85rem",
          color: UI.ink,
        }}
      >
        <input
          type="checkbox"
          checked={accepted}
          onChange={(e) => setAccepted(e.target.checked)}
          style={{ marginTop: 3 }}
        />
        <span>
          I'm the broker of this brokerage and accept the Bid to List referral agreement: when a seller chooses one of
          our agents, we pay HomeGentic, Inc. the referral fee before the seller's details are released (
          <Link to="/terms#bid-to-list" style={{ color: UI.blue }}>
            Terms, Bid to List
          </Link>
          ).
        </span>
      </label>
      <Button type="submit" variant="primary" loading={busy} disabled={!accepted}>
        Sign up brokerage
      </Button>
    </form>
  );
}

function BrokerView({
  brokerage,
  agents,
  fees,
  backFromStripe,
  onChange,
}: {
  brokerage: Brokerage;
  agents: BrokerageAgent[];
  fees: FeeRecord[];
  backFromStripe: boolean;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState("");
  const [payError, setPayError] = useState("");
  const nameOf = (id: string) => agents.find((a) => a.agentId === id)?.name ?? "Your agent";

  async function act(key: string, fn: () => Promise<void>, fallback: string) {
    setBusy(key);
    try {
      await fn();
      onChange();
    } catch (err) {
      toast.error(errorMessage(err, fallback));
    } finally {
      setBusy("");
    }
  }

  async function pay(fee: FeeRecord) {
    setBusy(fee.id);
    setPayError("");
    try {
      const url = await listingService.startFeeCheckout(fee.proposalId);
      if (!url) {
        setPayError("Card payments aren't set up yet. Nothing was charged.");
        setBusy("");
        return;
      }
      window.location.assign(url);
    } catch (err) {
      setPayError(errorMessage(err, "Couldn't open the payment page. Nothing was charged."));
      setBusy("");
    }
  }

  return (
    <>
      <div style={card}>
        <h2 style={h2}>{brokerage.name}</h2>
        <p style={body}>
          Licence {brokerage.licenseNumber} · broker {brokerage.brokerName} · bills to {brokerage.billingEmail}
        </p>
        <p style={{ ...body, color: brokerage.verified ? UI.green : UI.amberText }}>
          {brokerage.verified
            ? "Licence checked by HomeGentic. Your approved agents can bid."
            : "HomeGentic is checking the licence. Your agents can bid once it's done."}
        </p>
      </div>

      <div style={card}>
        <h2 style={h2}>Referral fees</h2>
        {backFromStripe && <p style={body}>Payment received. It shows as paid here once Stripe confirms it.</p>}
        {fees.length === 0 ? (
          <p style={body}>
            Nothing owed. When a seller chooses one of your agents, the fee shows here and we email you.
          </p>
        ) : (
          fees.map((f) => {
            const due = f.status === "Owed" || f.status === "Invoiced";
            return (
              <div
                key={f.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  borderTop: `1px solid ${UI.border}`,
                  paddingTop: 10,
                }}
              >
                <div style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: UI.ink }}>
                  {nameOf(f.agentId)} · {formatCents(f.amountCents)}
                </div>
                {due ? (
                  <Button variant="primary" onClick={() => pay(f)} disabled={busy === f.id}>
                    {busy === f.id ? "Opening Stripe…" : `Pay ${formatCents(f.amountCents)}`}
                  </Button>
                ) : (
                  <span style={{ fontFamily: V2_FONTS.mono, fontSize: "0.7rem", color: UI.green }}>{f.status}</span>
                )}
              </div>
            );
          })
        )}
        {payError && (
          <p role="alert" style={alertStyle}>
            {payError}
          </p>
        )}
      </div>

      <div style={card}>
        <h2 style={h2}>Agents</h2>
        {agents.length === 0 ? (
          <p style={body}>No agents yet. Ask them to join with licence number {brokerage.licenseNumber}.</p>
        ) : (
          agents.map((a) => (
            <div
              key={a.agentId}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                borderTop: `1px solid ${UI.border}`,
                paddingTop: 10,
              }}
            >
              <div style={{ fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: UI.ink }}>
                <div>{a.name}</div>
                <div style={{ fontSize: "0.75rem", color: UI.muted }}>
                  Licence {a.licenseNumber || "—"} · {a.approved ? "approved" : "asked to join"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                {!a.approved && (
                  <Button
                    variant="primary"
                    aria-label={`Approve ${a.name}`}
                    disabled={busy === a.agentId}
                    onClick={() => act(a.agentId, () => brokerageService.approveAgent(a.agentId), "Couldn't approve")}
                  >
                    Approve
                  </Button>
                )}
                <Button
                  variant="outline"
                  aria-label={`Remove ${a.name}`}
                  disabled={busy === a.agentId}
                  onClick={() =>
                    act(a.agentId, () => brokerageService.removeBrokerageAgent(a.agentId), "Couldn't remove")
                  }
                >
                  Remove
                </Button>
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}

export default function BrokeragePage() {
  const [searchParams] = useSearchParams();
  const backFromStripe = searchParams.get("fee_paid") !== null;
  const [loading, setLoading] = useState(true);
  const [brokerage, setBrokerage] = useState<Brokerage | null>(null);
  const [membership, setMembership] = useState<Membership | null>(null);
  const [memberOf, setMemberOf] = useState("");
  const [agents, setAgents] = useState<BrokerageAgent[]>([]);
  const [fees, setFees] = useState<FeeRecord[]>([]);

  const load = useCallback(async () => {
    try {
      const [b, m] = await Promise.all([brokerageService.getMyBrokerage(), brokerageService.getMyMembership()]);
      setBrokerage(b);
      setMembership(m);
      if (b) {
        const [a, f] = await Promise.all([brokerageService.getBrokerageAgents(), brokerageService.getBrokerageFees()]);
        setAgents(a);
        setFees(f);
      } else if (m) {
        setMemberOf((await brokerageService.getBrokerage(m.brokerage))?.name ?? m.brokerage);
      }
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't load your brokerage"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function leave() {
    try {
      await brokerageService.leaveBrokerage();
      setMembership(null);
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't leave the brokerage"));
    }
  }

  return (
    <Layout>
      <div
        style={{
          maxWidth: 760,
          margin: "0 auto",
          padding: "2rem 1.5rem 4rem",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        <h1
          style={{
            fontFamily: V2_FONTS.display,
            fontWeight: 800,
            fontSize: "clamp(24px,2.6vw,30px)",
            color: UI.ink,
            margin: 0,
          }}
        >
          Your brokerage
        </h1>
        <p style={body}>
          Bid to List referral fees are paid broker to broker. If a seller chooses your bid, your brokerage pays
          HomeGentic, Inc., a licensed Florida real estate broker, before the seller's details are released.
        </p>
        {loading ? (
          <p style={body}>Loading…</p>
        ) : brokerage ? (
          <BrokerView
            brokerage={brokerage}
            agents={agents}
            fees={fees}
            backFromStripe={backFromStripe}
            onChange={() => void load()}
          />
        ) : membership ? (
          <div style={card}>
            <h2 style={h2}>{memberOf || membership.brokerage}</h2>
            <p style={body}>
              {membership.approved
                ? "Your broker approved you. You can bid on Bid to List once HomeGentic has checked the brokerage's licence."
                : "You asked to join. Waiting for your broker to approve you."}
            </p>
            <Button variant="outline" onClick={leave}>
              Leave this brokerage
            </Button>
          </div>
        ) : (
          <>
            <JoinCard
              onJoined={(m, name) => {
                setMembership(m);
                setMemberOf(name);
              }}
            />
            <SignUpCard onSignedUp={(b) => setBrokerage(b)} />
          </>
        )}
      </div>
    </Layout>
  );
}
