import { useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Button } from "@/components/Button";
import { ToggleRow } from "@/components/ToggleRow";
import { errorMessage } from "@/services/candid";
import {
  AGENT_SCOPES,
  MAX_AGENT_DAYS,
  agentCheckUrl,
  agentSentLabel,
  connectAgentEndpoint,
  getAgentEndpoint,
  removeAgentEndpoint,
  type AgentEndpoint,
  getAgentOffersAllowed,
  getMyAgents,
  linkAgent,
  revokeAgent,
  setAgentOffersAllowed,
  type AgentLink,
  type AgentScope,
  type AgentStamp,
} from "@/services/contractorAgents";
import { V2_COLORS, V2_FONTS, V2_RADIUS } from "@/theme";

const DAY = 86_400_000;
const usd = (cents: number) => `$${Math.round(cents / 100).toLocaleString("en-US")}`;

const text = { fontFamily: V2_FONTS.body, fontSize: "0.875rem", color: V2_COLORS.muted, lineHeight: 1.6 } as const;
const input = {
  width: "100%",
  padding: "0.5rem 0.75rem",
  border: `1px solid ${V2_COLORS.border}`,
  borderRadius: V2_RADIUS.sm,
  fontFamily: V2_FONTS.body,
  fontSize: "0.9375rem",
} as const;
const fieldLabel = {
  display: "block",
  fontFamily: V2_FONTS.body,
  fontWeight: 500,
  fontSize: "0.875rem",
  color: V2_COLORS.ink,
  marginBottom: "0.375rem",
} as const;

function scopeSummary(l: AgentLink): string[] {
  return l.scopes.map((s) =>
    s === "submitQuote" && l.maxQuoteCents
      ? `Send quotes up to ${usd(l.maxQuoteCents)}`
      : AGENT_SCOPES.find((x) => x.key === s)!.label,
  );
}

function expiry(l: AgentLink, now = Date.now()): string {
  if (l.expiresAt <= now) return "Expired";
  const days = Math.ceil((l.expiresAt - now) / DAY);
  return `Expires in ${days} day${days === 1 ? "" : "s"}`;
}

/**
 * Where an agent can be reached (Phase 2): its A2A Agent Card, which
 * HomeGentic checks against /.well-known/homegentic-agents.json on the domain.
 */
function AgentWebAddress({ link }: { link: AgentLink }) {
  const [endpoint, setEndpoint] = useState<AgentEndpoint | null>(null);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = () =>
    getAgentEndpoint(link.agent)
      .then(setEndpoint)
      .catch(() => setEndpoint(null));
  useEffect(() => {
    void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [link.agent]);

  async function connect() {
    setProblem(null);
    setBusy(true);
    try {
      const r = await connectAgentEndpoint(link.agent, url);
      toast.success(`${link.name} is connected at ${r.domain}`);
      setOpen(false);
      setUrl("");
      await load();
    } catch (err) {
      setProblem(errorMessage(err, "Couldn't check that address just now."));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    try {
      await removeAgentEndpoint(link.agent);
      await load();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't remove the address"));
    }
  }

  if (endpoint)
    return (
      <p
        style={{
          ...text,
          fontSize: "0.8125rem",
          display: "flex",
          gap: "0.5rem",
          alignItems: "center",
          flexWrap: "wrap",
        }}
      >
        <span>Web address: {endpoint.domain}</span>
        <button
          type="button"
          aria-label={`Remove web address for ${link.name}`}
          onClick={remove}
          style={{
            background: "none",
            border: "none",
            padding: 0,
            color: V2_COLORS.blue,
            cursor: "pointer",
            font: "inherit",
          }}
        >
          Remove
        </button>
      </p>
    );
  if (!open)
    return (
      <button
        type="button"
        aria-label={`Connect web address for ${link.name}`}
        onClick={() => setOpen(true)}
        style={{
          ...text,
          fontSize: "0.8125rem",
          background: "none",
          border: "none",
          padding: 0,
          color: V2_COLORS.blue,
          cursor: "pointer",
          display: "block",
        }}
      >
        Connect its web address
      </button>
    );
  return (
    <div style={{ marginTop: "0.5rem" }}>
      <label htmlFor={`agent-card-${link.agent}`} style={fieldLabel}>
        Agent Card address
      </label>
      <input
        id={`agent-card-${link.agent}`}
        style={input}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://yourbusiness.com/.well-known/agent-card.json"
      />
      <p style={{ ...text, fontSize: "0.75rem", margin: "0.375rem 0" }}>
        If your agent speaks A2A, HomeGentic's assistant can ask it for availability and estimates for homeowners. First
        publish https://yourbusiness.com/.well-known/homegentic-agents.json containing {`{"agents": ["${link.agent}"]}`}{" "}
        so we can tell the domain is yours.
      </p>
      {problem && (
        <p role="alert" style={{ ...text, color: V2_COLORS.ink, fontSize: "0.8125rem" }}>
          {problem}
        </p>
      )}
      <Button size="sm" onClick={connect} disabled={busy || !url.trim()}>
        Check and connect
      </Button>
    </div>
  );
}

/**
 * Settings → AI agents (contractors): the AI agents allowed to act for the
 * business in HomeGentic (contractor.linkAgent / revokeAgent). Only verified
 * businesses can add one; the canister's refusal is shown as written.
 */
export function ContractorAgentsSettings() {
  const [agents, setAgents] = useState<AgentLink[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<AgentScope[]>(["readLeads"]);
  const [maxDollars, setMaxDollars] = useState("");
  const [days, setDays] = useState("30");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const reload = () =>
    getMyAgents()
      .then((a) => {
        setAgents(a);
        setLoadFailed(false);
      })
      .catch(() => {
        setAgents([]);
        setLoadFailed(true);
      });

  useEffect(() => {
    void reload();
  }, []);

  const toggleScope = (s: AgentScope) =>
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));

  async function add() {
    setProblem(null);
    setSaving(true);
    try {
      const dollars = Number(maxDollars);
      const ordered = AGENT_SCOPES.map((s) => s.key).filter((k) => scopes.includes(k));
      await linkAgent({
        agent: key.trim(),
        name: name.trim(),
        scopes: ordered,
        maxQuoteCents: ordered.includes("submitQuote") && dollars > 0 ? Math.round(dollars * 100) : null,
        days: Number(days),
      });
      toast.success("Agent added");
      setKey("");
      setName("");
      setMaxDollars("");
      await reload();
    } catch (err) {
      setProblem(errorMessage(err, "Couldn't add the agent"));
    } finally {
      setSaving(false);
    }
  }

  async function renew(l: AgentLink) {
    try {
      await linkAgent({
        agent: l.agent,
        name: l.name,
        scopes: l.scopes,
        maxQuoteCents: l.maxQuoteCents,
        days: MAX_AGENT_DAYS,
      });
      toast.success(`${l.name} renewed for ${MAX_AGENT_DAYS} days`);
      await reload();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't renew the agent"));
    }
  }

  async function revoke(l: AgentLink) {
    try {
      await revokeAgent(l.agent);
      toast.success(`${l.name} can no longer act for you`);
      await reload();
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't revoke the agent"));
    }
  }

  return (
    <div>
      <h3
        style={{
          fontFamily: V2_FONTS.body,
          fontWeight: 700,
          fontSize: "1rem",
          color: V2_COLORS.ink,
          margin: "0 0 0.5rem",
        }}
      >
        AI agents
      </h3>
      <p style={{ ...text, marginBottom: "0.5rem" }}>
        An AI agent you add, such as an AI receptionist or a bot your office runs, acts for your business in HomeGentic:
        it can see new leads, offer visit times and send quotes, as you choose. Everything it sends is labelled as sent
        by your assistant, and it can't accept work, sign jobs, take payments or change your profile. Only verified
        businesses can add agents.
      </p>
      <p style={{ ...text, marginBottom: "0.5rem" }}>
        Quotes your agent sends are real bids from you, with the same terms and referral fee as your own. Set a limit
        you're comfortable with.
      </p>
      <p style={{ ...text, marginBottom: "1rem" }}>
        Anyone can check an agent's key on HomeGentic's public check page. They see your business name, how HomeGentic
        verified you (your licence number, if that's how), the agent's name, its web address if you connect one, what it
        may do and when its key expires, but not your quote limit. Share the link so homeowners and other businesses can
        tell your agent is really yours.
      </p>

      {agents === null ? null : agents.length === 0 ? (
        <p style={{ ...text, marginBottom: "1rem" }}>No agents yet.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: "0 0 1.25rem" }}>
          {agents.map((l) => (
            <li
              key={l.agent}
              data-testid={`agent-${l.agent}`}
              style={{
                border: `1px solid ${V2_COLORS.border}`,
                borderRadius: V2_RADIUS.sm,
                padding: "0.75rem 1rem",
                marginBottom: "0.5rem",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "flex-start" }}>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontFamily: V2_FONTS.body, fontWeight: 600, color: V2_COLORS.ink }}>{l.name}</p>
                  <p style={{ ...text, fontSize: "0.8125rem" }}>{scopeSummary(l).join(" · ")}</p>
                  <p style={{ ...text, fontSize: "0.8125rem" }}>{expiry(l)}</p>
                  {l.pending && (
                    <p style={{ ...text, fontSize: "0.8125rem", color: V2_COLORS.ink }}>
                      Waiting for the agent to accept. It can't act for you until its key calls acceptAgentLink with
                      your principal.
                    </p>
                  )}
                  <p
                    style={{
                      fontFamily: V2_FONTS.mono,
                      fontSize: "0.6875rem",
                      color: V2_COLORS.muted,
                      wordBreak: "break-all",
                    }}
                  >
                    {l.agent}
                  </p>
                  <a
                    href={agentCheckUrl(l.agent)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Public check for ${l.name}`}
                    style={{ ...text, fontSize: "0.8125rem", color: V2_COLORS.blue }}
                  >
                    Public check link
                  </a>
                  <AgentWebAddress link={l} />
                </div>
                <div style={{ display: "flex", gap: "0.5rem", flexShrink: 0 }}>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Renew ${l.name} for ${MAX_AGENT_DAYS} days`}
                    onClick={() => renew(l)}
                  >
                    Renew
                  </Button>
                  <Button variant="outline" size="sm" aria-label={`Revoke ${l.name}`} onClick={() => revoke(l)}>
                    Revoke
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {loadFailed && (
        <p role="status" style={{ ...text, fontSize: "0.8125rem", marginBottom: "1rem" }}>
          Couldn't load your agents. Reload the page to try again.
        </p>
      )}

      <div style={{ display: "grid", gap: "0.875rem", maxWidth: "32rem" }}>
        <div>
          <label htmlFor="agent-key" style={fieldLabel}>
            Agent key (principal)
          </label>
          <input
            id="agent-key"
            style={input}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="The principal your agent prints"
          />
        </div>
        <div>
          <label htmlFor="agent-name" style={fieldLabel}>
            Name
          </label>
          <input
            id="agent-name"
            style={input}
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            placeholder="Front desk"
          />
        </div>
        <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
          <legend style={fieldLabel}>What it may do</legend>
          {AGENT_SCOPES.map((s) => (
            <label
              key={s.key}
              style={{ ...text, color: V2_COLORS.ink, display: "flex", gap: "0.5rem", alignItems: "center" }}
            >
              <input type="checkbox" checked={scopes.includes(s.key)} onChange={() => toggleScope(s.key)} />
              {s.label}
            </label>
          ))}
        </fieldset>
        {scopes.includes("submitQuote") && (
          <div>
            <label htmlFor="agent-max" style={fieldLabel}>
              Largest quote it may send ($)
            </label>
            <input
              id="agent-max"
              style={input}
              inputMode="numeric"
              value={maxDollars}
              onChange={(e) => setMaxDollars(e.target.value)}
            />
          </div>
        )}
        <div>
          <label htmlFor="agent-days" style={fieldLabel}>
            Days until the key expires
          </label>
          <input
            id="agent-days"
            style={input}
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </div>
        {problem && (
          <p role="alert" style={{ ...text, color: V2_COLORS.ink, fontSize: "0.8125rem" }}>
            {problem}
          </p>
        )}
        <div>
          <Button onClick={add} disabled={saving}>
            Add agent
          </Button>
        </div>
        <p style={{ ...text, fontSize: "0.8125rem" }}>
          Your agent signs its calls with its own key. The developer guide (docs/CONTRACTOR_AGENTS.md) shows how to make
          one and which calls it can use.
        </p>
      </div>
    </div>
  );
}

/**
 * Settings → Privacy (homeowners): whether contractors' assistants may send
 * this homeowner quotes and visit times (quote.setAgentOffersAllowed).
 */
export function AgentOffersSetting() {
  const [allowed, setAllowed] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    getAgentOffersAllowed()
      .then((v) => {
        if (live) setAllowed(v);
      })
      .catch(() => {
        if (live) setAllowed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  async function change(next: boolean) {
    if (allowed === null) return;
    setAllowed(next);
    try {
      await setAgentOffersAllowed(next);
    } catch (err) {
      setAllowed(!next);
      toast.error(errorMessage(err, "Couldn't save that setting"));
    }
  }

  return (
    <ToggleRow
      label="Offers from contractors' assistants"
      desc="Some contractors let an AI assistant send quotes and visit times for them. Their offers are always labelled, and you still choose. Off: those contractors must send offers themselves."
      value={allowed ?? true}
      onChange={change}
      disabled={allowed === null}
      last
    />
  );
}

/** The label on a quote or visit offer a contractor's agent sent. */
export function AgentSentNote({
  businessName,
  stamp,
  what = "quote",
}: {
  businessName?: string;
  stamp: AgentStamp;
  what?: "quote" | "visit";
}) {
  return (
    <p
      style={{
        fontFamily: V2_FONTS.mono,
        fontSize: "0.6rem",
        letterSpacing: "0.04em",
        color: V2_COLORS.muted,
        marginTop: "0.25rem",
      }}
    >
      {agentSentLabel(businessName, stamp, what)}
    </p>
  );
}
