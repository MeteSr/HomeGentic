/**
 * /ai-assistants: help for the HomeGentic app in Claude and ChatGPT (public,
 * no sign-in). The Claude and ChatGPT directory listings link here as their
 * documentation (docs/MCP_DIRECTORY_SUBMISSION.md).
 *
 * The app is the voice Worker's MCP server (agents/voice/src/mcp/). Keep this
 * page in step with it: the tool titles below are the ones in tools.ts, and
 * "what it can't do" and the 30-day limit are the consent page's (oauth.ts).
 * AssistantHelpPage.test.tsx fails when they drift.
 */

import React from "react";
import { Link } from "react-router-dom";
import { RouteHead } from "@/components/RouteHead";
import { PublicNav } from "@/components/PublicNav";
import { PublicFooter } from "@/components/PublicFooter";
import { Main } from "@/components/MainLandmark";
import { SUPPORT_EMAIL } from "@/utils/support";
import { V2_COLORS, V2_FONTS } from "@/theme";

const C = V2_COLORS;
const F = V2_FONTS;

/**
 * The server's address for adding HomeGentic by hand (`${MCP_ORIGIN}`, no
 * path), before or instead of the directory listing. Leave it null until the
 * server is live on mainnet; the page then shows only the directory route.
 */
const MCP_SERVER_URL: string | null = null;

const TOOLS: { title: string; what: string }[] = [
  { title: "List my homes", what: "Your homes on HomeGentic, with each address and the year it was built." },
  {
    title: "Home summary",
    what: "One home at a glance: how many jobs are recorded and signed by both you and the contractor, what they cost in all, the most recent work and the next planned tasks. Shown as a card in the chat.",
  },
  {
    title: "Look up home records",
    what: "Answers from your own records: jobs, bills and fixed costs, insurance and warranty details, planned maintenance, recurring services and smart-home alerts. For example, what you've spent on HVAC since 2023, or when your insurance renews.",
  },
  {
    title: "Typical price range",
    what: "The typical U.S. low, median and high price for a kind of work. A national figure, not a quote.",
  },
  {
    title: "Request quotes from contractors",
    what: "Opens a quote request for one of your homes so licensed contractors near you can send bids. They see the kind of work, your description, the urgency and the ZIP code. Free accounts can have 3 open requests. You compare and accept bids in the HomeGentic app, and you can cancel the request there.",
  },
];

const TROUBLE: { q: string; a: React.ReactNode }[] = [
  {
    q: "It says I have no homes, or not the homes I expect.",
    a: "You signed in with a different Internet Identity than the one you use on homegentic.app, so you reached another account. Disconnect, connect again, and sign in the same way you do on the website.",
  },
  {
    q: "It worked before and now it doesn't.",
    a: "Each connection ends after 30 days at most, or sooner if you disconnected it. Connect HomeGentic again from the assistant.",
  },
  {
    q: "The assistant says access was denied.",
    a: "Cancel was chosen on the HomeGentic page or during sign-in. Start connecting again and choose Continue.",
  },
  {
    q: "It couldn't open a quote request.",
    a: (
      <>
        Free accounts can have 3 open quote requests. Close one in the app, or see{" "}
        <Link to="/pricing" style={{ color: C.blue }}>
          Pro
        </Link>{" "}
        for unlimited requests.
      </>
    ),
  },
  {
    q: "HomeGentic isn't answering.",
    a: "Try again in a few minutes. If it keeps happening, email us and say which assistant you use and roughly when it failed.",
  },
];

const h2: React.CSSProperties = {
  fontFamily: F.display,
  fontWeight: 800,
  fontSize: "1.375rem",
  margin: "2.5rem 0 0.75rem",
};
const p: React.CSSProperties = { lineHeight: 1.7, margin: "0 0 0.75rem" };
const code: React.CSSProperties = {
  fontFamily: F.mono,
  fontSize: "0.8125rem",
  background: C.lblue,
  padding: "0.125rem 0.375rem",
  borderRadius: 6,
  wordBreak: "break-all",
};

/** Steps 2 to 4 of connecting, the same in either assistant. */
function SignInSteps({ app }: { app: string }) {
  return (
    <>
      <li>
        A HomeGentic page opens. It names {app}, lists what it will be able to do, and says the connection lasts up to
        30 days. Choose <strong>Continue</strong>.
      </li>
      <li>
        Sign in with Internet Identity, the same way you sign in on homegentic.app. {app} never sees your Internet
        Identity.
      </li>
      <li>You're back in {app}. Try "Give me a summary of my house on HomeGentic."</li>
    </>
  );
}

export default function AssistantHelpPage({ serverUrl = MCP_SERVER_URL }: { serverUrl?: string | null }) {
  const mcpUrl = serverUrl ? `${serverUrl.replace(/\/+$/, "")}/mcp` : null;

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        background: C.paper,
        fontFamily: F.body,
        color: C.ink,
      }}
    >
      <RouteHead path="/ai-assistants" />
      <PublicNav />
      <Main style={{ flex: 1, padding: "3rem 1rem 5rem", display: "flex", justifyContent: "center" }}>
        <article style={{ width: "100%", maxWidth: "44rem" }}>
          <h1
            style={{
              fontFamily: F.display,
              fontWeight: 800,
              fontSize: "clamp(1.75rem, 4vw, 2.5rem)",
              lineHeight: 1.1,
              margin: "0 0 0.75rem",
            }}
          >
            HomeGentic in Claude and ChatGPT
          </h1>
          <p style={{ ...p, color: C.muted }}>
            Connect HomeGentic to Claude or ChatGPT and ask about your home in the chat: what's been done, by whom, what
            it cost and what's due next. The assistant can also open a quote request for you. It acts only as you, with
            the access you have in the app. You need a HomeGentic account (free) with at least one home.
          </p>

          <h2 style={h2}>Connect in Claude</h2>
          <ol style={{ ...p, paddingLeft: "1.25rem" }}>
            <li>
              In Claude, open Settings → Connectors, find HomeGentic and choose <strong>Connect</strong>.
              {mcpUrl && (
                <>
                  {" "}
                  You can also choose Add custom connector and enter <span style={code}>{mcpUrl}</span>.
                </>
              )}
            </li>
            <SignInSteps app="Claude" />
          </ol>

          <h2 style={h2}>Connect in ChatGPT</h2>
          <ol style={{ ...p, paddingLeft: "1.25rem" }}>
            <li>
              In ChatGPT, find HomeGentic in the apps directory and choose <strong>Connect</strong>.
              {mcpUrl && (
                <>
                  {" "}
                  With developer mode on, you can also add it as a custom connector at{" "}
                  <span style={code}>{mcpUrl}</span>.
                </>
              )}
            </li>
            <SignInSteps app="ChatGPT" />
          </ol>

          <h2 style={h2}>What it can do</h2>
          <p style={p}>The assistant picks these as your questions need them. All but the last only read.</p>
          <dl style={{ margin: 0 }}>
            {TOOLS.map((t) => (
              <div key={t.title} style={{ borderTop: `1px solid ${C.border}`, padding: "0.75rem 0" }}>
                <dt style={{ fontWeight: 700 }}>{t.title}</dt>
                <dd style={{ margin: "0.25rem 0 0", lineHeight: 1.6, color: C.muted }}>{t.what}</dd>
              </div>
            ))}
          </dl>

          <h2 style={h2}>What it can't do</h2>
          <p style={p}>It can't accept bids, pay, sign, share reports or transfer anything.</p>
          <p style={p}>
            It can't delete records or change your account, and nothing is booked or paid from the chat. Signing a job,
            accepting a bid and paying a contractor all happen in the HomeGentic app.
          </p>

          <h2 style={h2}>Your data</h2>
          <ul style={{ ...p, paddingLeft: "1.25rem" }}>
            <li>
              What a request returns, such as your home's address, jobs and planned tasks, goes to the assistant's
              provider (Anthropic for Claude, OpenAI for ChatGPT) and is handled under their privacy policy.
            </li>
            <li>
              To make requests as you, our server keeps the sign-in key for the connection, encrypted so that only the
              access token the assistant holds can unlock it, for at most 30 days.
            </li>
            <li>
              HomeGentic doesn't read your chats, the assistant's memory or files you give it. We see only the requests
              the assistant sends us.
            </li>
          </ul>
          <p style={p}>
            The full details are in our{" "}
            <Link to="/privacy#sharing" style={{ color: C.blue }}>
              privacy policy
            </Link>
            .
          </p>

          <h2 style={h2}>Disconnect</h2>
          <p style={p}>
            In HomeGentic, open{" "}
            <Link to="/settings?tab=assistants" style={{ color: C.blue }}>
              Settings → AI assistants
            </Link>
            . Connected assistants are listed with the date each connection ends. Choose <strong>Disconnect</strong> and
            that assistant's access ends at once.
          </p>
          <p style={p}>
            You can also remove HomeGentic in Claude's connector settings or ChatGPT's app settings. Every connection
            ends by itself after 30 days at most; connect again to keep using it.
          </p>

          <h2 style={h2}>Troubleshooting</h2>
          <dl style={{ margin: 0 }}>
            {TROUBLE.map((t) => (
              <div key={t.q} style={{ borderTop: `1px solid ${C.border}`, padding: "0.75rem 0" }}>
                <dt style={{ fontWeight: 700 }}>{t.q}</dt>
                <dd style={{ margin: "0.25rem 0 0", lineHeight: 1.6, color: C.muted }}>{t.a}</dd>
              </div>
            ))}
          </dl>

          <h2 style={h2}>Get help</h2>
          <p style={p}>
            Email{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} style={{ color: C.blue, fontWeight: 600 }}>
              {SUPPORT_EMAIL}
            </a>
            . Say which assistant you use, roughly when it happened and what you asked. We'll never ask for your
            Internet Identity recovery phrase. For anything else about HomeGentic, see{" "}
            <Link to="/support" style={{ color: C.blue }}>
              Support
            </Link>
            .
          </p>
        </article>
      </Main>
      <PublicFooter />
    </div>
  );
}
