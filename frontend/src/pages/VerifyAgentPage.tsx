/**
 * /verify-agent: check an AI agent's key (public, no sign-in).
 *
 * A verified contractor can let an AI agent act for their business in
 * HomeGentic (Settings → AI agents). Anyone the agent talks to, such as a
 * homeowner, another platform or another AI agent, can paste its key here and
 * see which business controls it, how HomeGentic verified that business, what
 * the agent may do and when its key expires. The answer comes from the
 * contractor canister's public getAgentRegistration method.
 */

import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ShieldCheck, ShieldAlert } from "lucide-react";
import { RouteHead } from "@/components/RouteHead";
import { PublicNav } from "@/components/PublicNav";
import { PublicFooter } from "@/components/PublicFooter";
import { Main } from "@/components/MainLandmark";
import { errorMessage } from "@/services/candid";
import { AGENT_SCOPES, CONTRACTOR_CANISTER_ID, checkAgent, type AgentCheck } from "@/services/contractorAgents";
import { V2_COLORS, V2_FONTS } from "@/theme";

const C = V2_COLORS;
const F = V2_FONTS;

type Result = { status: "found"; reg: AgentCheck } | { status: "none" } | { status: "error"; message: string };

const SCOPE_TEXT: Record<string, string> = {
  readLeads: "See new leads and the business's quotes",
  offerVisitTimes: "Offer visit times on accepted quotes",
  submitQuote: "Send quotes for the business",
};

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        gap: "1rem",
        padding: "0.5rem 0",
        borderBottom: `1px solid ${C.border}`,
      }}
    >
      <span style={{ color: C.muted }}>{k}</span>
      <span style={{ textAlign: "right", fontWeight: 600 }}>{v}</span>
    </div>
  );
}

function verifiedText(r: AgentCheck): string {
  return r.verifiedBy.kind === "license"
    ? `Florida licence ${r.verifiedBy.licenseNumber}, active and in the business's name (checked with Florida DBPR)`
    : "Verified by HomeGentic staff";
}

export default function VerifyAgentPage() {
  const [params] = useSearchParams();
  const initial = params.get("key") ?? "";
  const [key, setKey] = useState(initial);
  const [result, setResult] = useState<Result | null>(null);
  const [checking, setChecking] = useState(false);

  const check = async (k: string) => {
    setChecking(true);
    try {
      const reg = await checkAgent(k);
      setResult(reg ? { status: "found", reg } : { status: "none" });
    } catch (e) {
      setResult({ status: "error", message: errorMessage(e, "Couldn't check that key. Try again in a moment.") });
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (initial.trim()) void check(initial);
    // Only the key the page was opened with.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const card: React.CSSProperties = {
    background: C.paper,
    border: `1.5px solid ${C.border}`,
    borderRadius: 24,
    padding: "1.75rem",
    marginBottom: "1.5rem",
  };
  const canister = CONTRACTOR_CANISTER_ID || "<contractor canister id>";
  const shownKey = key.trim() || "<agent key>";

  return (
    <div
      style={{
        minHeight: "100vh",
        background: C.paper,
        display: "flex",
        flexDirection: "column",
        fontFamily: F.body,
        color: C.ink,
      }}
    >
      <RouteHead path="/verify-agent" />
      <PublicNav />
      <Main style={{ flex: 1, padding: "3rem 1rem", display: "flex", justifyContent: "center" }}>
        <div style={{ width: "100%", maxWidth: "40rem" }}>
          <h1
            style={{
              fontFamily: F.display,
              fontWeight: 800,
              fontSize: "clamp(1.75rem, 4vw, 2.5rem)",
              lineHeight: 1.1,
              margin: "0 0 0.75rem",
            }}
          >
            Check an AI agent
          </h1>
          <p style={{ color: C.muted, lineHeight: 1.7, margin: "0 0 2rem" }}>
            Verified contractors on HomeGentic can let an AI agent, such as an AI receptionist, act for their business.
            Each agent signs with its own key. Paste the key to see which business controls it, how HomeGentic verified
            that business, and what the agent is allowed to do.
          </p>

          <form
            style={card}
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim()) void check(key);
            }}
          >
            <label htmlFor="agent-check-key" style={{ display: "block", fontWeight: 600, marginBottom: "0.5rem" }}>
              Agent key
            </label>
            <input
              id="agent-check-key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="The principal the agent gave you"
              style={{
                width: "100%",
                boxSizing: "border-box",
                fontFamily: F.mono,
                fontSize: "0.8125rem",
                border: `1px solid ${C.border}`,
                borderRadius: 10,
                padding: "0.75rem",
              }}
            />
            <button
              type="submit"
              disabled={!key.trim() || checking}
              style={{
                marginTop: "0.75rem",
                background: C.blue,
                color: "#fff",
                border: "none",
                borderRadius: 100,
                padding: "0.625rem 1.25rem",
                fontWeight: 600,
                cursor: "pointer",
                opacity: !key.trim() || checking ? 0.5 : 1,
              }}
            >
              {checking ? "Checking…" : "Check agent"}
            </button>
          </form>

          {result && (
            <div
              style={{ ...card, borderColor: result.status === "found" ? C.blue : "#C94C2E" }}
              role="status"
              data-testid="agent-check-result"
            >
              {result.status === "found" ? (
                <>
                  <p
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      fontWeight: 700,
                      fontSize: "1.0625rem",
                      margin: "0 0 1rem",
                    }}
                  >
                    <ShieldCheck size={20} color={C.blue} aria-hidden="true" />
                    {result.reg.name} acts for {result.reg.businessName}
                  </p>
                  <Row k="Business" v={result.reg.businessName} />
                  <Row k="How HomeGentic verified it" v={verifiedText(result.reg)} />
                  <Row
                    k="May"
                    v={AGENT_SCOPES.filter((s) => result.reg.scopes.includes(s.key)).map((s) => (
                      <span key={s.key} style={{ display: "block" }}>
                        {SCOPE_TEXT[s.key]}
                      </span>
                    ))}
                  />
                  <Row k="Key expires" v={new Date(result.reg.expiresAt).toLocaleDateString()} />
                  {result.reg.endpoint && (
                    <Row
                      k="Web address"
                      v={
                        <>
                          <a
                            href={result.reg.endpoint.cardUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: C.blue }}
                          >
                            {result.reg.endpoint.domain}
                          </a>
                          <span style={{ display: "block", fontWeight: 400, color: C.muted, fontSize: "0.8125rem" }}>
                            The domain lists this key. Checked{" "}
                            {new Date(result.reg.endpoint.checkedAt).toLocaleDateString()}
                          </span>
                        </>
                      }
                    />
                  )}
                  <p style={{ color: C.muted, lineHeight: 1.6, fontSize: "0.8125rem", margin: "1rem 0 0" }}>
                    This shows which business controls the key. It isn't a review of the agent or of the business's
                    work. Agents can't accept work, sign jobs or take payments in HomeGentic.
                  </p>
                </>
              ) : result.status === "none" ? (
                <>
                  <p style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, margin: "0 0 0.5rem" }}>
                    <ShieldAlert size={20} color="#C94C2E" aria-hidden="true" /> Not a live HomeGentic agent
                  </p>
                  <p style={{ color: C.muted, lineHeight: 1.6, margin: 0 }}>
                    HomeGentic has no live agent with this key. It may never have been registered, or it has expired,
                    been revoked, or its business is no longer verified. Don't treat it as acting for any business on
                    HomeGentic.
                  </p>
                </>
              ) : (
                <p style={{ margin: 0 }}>{result.message}</p>
              )}
            </div>
          )}

          <div style={card}>
            <h2 style={{ fontFamily: F.display, fontSize: "1.125rem", margin: "0 0 0.5rem" }}>Check it without us</h2>
            <p style={{ color: C.muted, lineHeight: 1.6, margin: "0 0 0.75rem" }}>
              The registry lives in HomeGentic's contractor canister on the Internet Computer. Ask it directly with the
              public <code>getAgentRegistration</code> method. Sent as an update call (the default for{" "}
              <code>icp canister call</code>), the answer is agreed and signed by the whole subnet, not by one server.
            </p>
            <pre
              style={{
                fontFamily: F.mono,
                fontSize: "0.6875rem",
                background: "rgba(11,13,26,0.04)",
                borderRadius: 10,
                padding: "0.75rem",
                overflowX: "auto",
                margin: 0,
              }}
            >{`icp canister call ${canister} getAgentRegistration '(principal "${shownKey}")' -e ic`}</pre>
            <p style={{ color: C.muted, lineHeight: 1.6, fontSize: "0.8125rem", margin: "0.75rem 0 0" }}>
              AI assistants connected through ICP MCP can call the same method. The quote limit a business sets for its
              agent is private, so it shows as empty here.
            </p>
          </div>
        </div>
      </Main>
      <PublicFooter />
    </div>
  );
}
