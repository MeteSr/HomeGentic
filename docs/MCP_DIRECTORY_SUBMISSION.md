# Listing HomeGentic in the Claude and ChatGPT directories

The HomeGentic app for ChatGPT and Claude is the voice Worker's MCP server (`agents/voice/src/mcp/`,
docs/ARCHITECTURE.md → HomeGentic's own MCP server). This page holds what each directory asks for, the text to
paste, and what the owner still has to do. Claude's requirements were read on 2026-12-01 from
claude.com/docs/connectors/building/submission and the Software Directory Policy (support.claude.com article
13145358, October 27, 2026). OpenAI's developer site couldn't be reached from the build environment that day, so
the ChatGPT section is from memory of the Apps SDK docs and must be checked against
developers.openai.com/apps-sdk before submitting.

## Before either submission

| Item | Who | Status |
|---|---|---|
| Server live on mainnet: `MCP_ORIGIN` set on the production Worker, plus `CANISTER_ID_QUOTE`, `_BILLS`, `_MAINTENANCE`, `_RECURRING`, `_SENSOR` (docs/AI_CONNECTORS.md → HomeGentic's own app) | Owner | Not yet |
| Privacy policy says what the app reads, what the server holds and how to disconnect (`PrivacyPolicyPage`, "The HomeGentic app in ChatGPT and Claude") | Done in code | Live after the next frontend deploy |
| Reviewer test account with sample data (see below) | Owner | Not yet |
| Support contact: `SUPPORT_EMAIL` in `frontend/src/utils/support.ts`, now `support@homegentic.app` (the address `/support` already shows) | Owner | Confirm that mailbox receives mail, or change the constant |
| Public documentation page: `https://homegentic.app/ai-assistants` (`AssistantHelpPage`: how to connect, what it can and can't do, data, disconnecting, troubleshooting, support) | Done in code | Live after the next frontend deploy. Once the server is live, set `MCP_SERVER_URL` in that page to show the custom connector address |
| Disconnecting works: the production frontend build has `VITE_AI_CONNECTORS=1`, or Settings → AI assistants (where the help page and consent page send people to disconnect) doesn't show | Owner | Not yet |
| Every tool tried in a real client as a custom connector (Claude: Settings → Connectors → Add custom connector → `${MCP_ORIGIN}/mcp`; ChatGPT: developer mode) | Owner or a thread | After mainnet |

No new secrets: the screens are served by the same Worker and need no settings of their own.

### Reviewer test account

Both directories need an account a reviewer can sign in to without help. HomeGentic signs in with Internet
Identity, which uses passkeys, so a password can't simply be handed over. Use Internet Identity's Google sign-in:

1. Create a Google account only for reviews (no 2-step prompts that need a phone, or give the reviewers a backup
   code list).
2. On homegentic.app, sign in with Internet Identity → Continue with Google, using that account.
3. Add one home and enough sample records that every tool returns something: about ten jobs (some dual-signed),
   a few planned maintenance tasks, one bill. Keep it on Free so the 3-open-quote limit shows up honestly.
4. Give the reviewers the Google address and password in the submission form's credentials field, never in the
   listing text.

## What the server offers

| Tool | Title | Annotations | Screen |
|---|---|---|---|
| `list_my_homes` | List my homes | read-only | – |
| `get_home_summary` | Home summary | read-only | `ui://homegentic/home-summary.html` |
| `query_home_records` | Look up home records | read-only | – |
| `get_price_range` | Typical price range | read-only | – |
| `create_quote_request` | Request quotes from contractors | not read-only, not destructive (the user can cancel it; nothing is booked or paid) | `ui://homegentic/quote-request.html` |

The screens (MCP Apps, `text/html;profile=mcp-app`, `agents/voice/src/mcp/apps.ts`) load nothing from the
network: their CSP allowlists are empty and they draw only the tool result the client hands them. The one link
they open is "Open in HomeGentic", through the client (`ui/open-link`), to `FRONTEND_ORIGIN`. No `_meta.ui.domain`
is set, because a screen with no network access doesn't need a fixed sandbox origin.

## Claude (claude.ai/directory/manage → Submit new → MCP connector)

Anyone on a paid Claude plan can submit. New listings are "Community" after an automated scan; some get human
review. Escalations: mcp-review@anthropic.com.

| Field | Paste |
|---|---|
| Connection URL | `${MCP_ORIGIN}/mcp` (Streamable HTTP) |
| Server name | HomeGentic |
| One-liner (≤200) | Your home's maintenance record in Claude: what was done, by whom, what it cost and what's due next, and quote requests to local contractors. |
| Description (≤2,000) | See below |
| Categories (1–5) | Home & lifestyle, Productivity (pick the closest the portal offers) |
| Documentation URL | `https://homegentic.app/ai-assistants` |
| Privacy policy URL | `https://homegentic.app/privacy` |
| Support contact | `support@homegentic.app` (or whatever `SUPPORT_EMAIL` is changed to) |
| Icon | `frontend/public/icon-512.png` |
| URL slug | `homegentic` (permanent once published) |
| Reads or writes | Both: reads records; one write opens a quote request |
| Prerequisites | A HomeGentic account (free) with at least one home |
| Authentication | OAuth 2.1 with PKCE, dynamic client registration and client ID metadata documents; no client ID or secret to enter |
| Data handling | Our own API (first party); no health data; no sponsored content |
| Allowed link URIs | `https://homegentic.app` (the production `FRONTEND_ORIGIN`) |

**Description.** HomeGentic keeps a home's maintenance record: jobs done, who did them, what they cost, permits
and warranties, planned maintenance, bills and smart-home alerts. Jobs a homeowner and contractor both sign are
locked, so the record holds up when the home is sold or insured. Connect HomeGentic and ask Claude about your
home: what's been done to the roof, what you've spent on HVAC since you moved in, what's due this winter, or what
a job usually costs. Claude can also open a quote request so licensed contractors near you can send bids; you
compare and accept bids in the HomeGentic app, and nothing is booked or paid from the chat. Claude acts only as
you, with the access you have in the app, and you can disconnect it at any time in HomeGentic's Settings, AI
assistants. Requires a HomeGentic account, free at homegentic.app.

**Example prompts (at least three; one per screenshot):**

1. "Give me a summary of my house on HomeGentic." → `get_home_summary`, home summary card
2. "How much have I spent on HVAC since 2023?" → `query_home_records` (job, sum of amountCents)
3. "My roof lost a few shingles in the storm. Get me quotes from roofers." → asks to confirm, then
   `create_quote_request`, quote request card
4. "What does a water heater replacement usually cost?" → `get_price_range`
5. "When does my insurance renew, and what maintenance is planned this month?" → `query_home_records` (property,
   maintenance)

**Screenshots.** PNG, at least 1000px wide, 3 to 5, cropped to the app's response with no prompt in the image;
the prompt goes in the form beside each one. `node --experimental-strip-types scripts/mcp-app-screenshots.mjs
<outDir>` makes four (home summary and quote request, light and dark) from made-up sample data. Better still,
replace them with captures from a real Claude conversation once the server is live.

**Compliance step.** The seven acknowledgments are all required. Notes for the ones that need thought:
financial transactions (nothing moves money: quote requests book and pay nothing), prompt injection (record text
other people wrote is labelled as data in every result, and the assistant evals in `agents/voice/evals/` cover
it), conversation data (the server never asks for or stores chats, memory or files).

After listing, tell Anthropic about material changes to tools, descriptions, data practices or endpoints
(policy 3H); a new write tool counts.

## ChatGPT (OpenAI Platform → Apps → submit for review)

Unverified on 2026-12-01; check every line against developers.openai.com/apps-sdk before submitting.

- The submitting organisation must be verified in the OpenAI Platform, and the submitter needs owner rights there.
- Same server URL, OAuth and test account as Claude. Reviewers need credentials that work without a phone.
- The server already sets what ChatGPT reads besides the MCP Apps keys: `openai/outputTemplate`,
  `openai/toolInvocation/invoking` and `/invoked` on tools; `openai/widgetCSP` (empty), `openai/widgetDescription`
  and `openai/widgetPrefersBorder` on the screens. The screens also draw `window.openai.toolOutput` when a client
  hands the result over that way, and open links with `openExternal`.
- Expect to give: app name, short and long description, icon, privacy policy URL, support contact, test prompts
  with expected answers (reuse the Claude list), screenshots, and a reason for each tool's annotations.

## Owner decisions still open

- Whose account submits each listing (Claude: any paid plan in the org; ChatGPT: a verified OpenAI org), and
  accepting Anthropic's Software Directory Terms and OpenAI's app terms.
- Whether `support@homegentic.app` is the support address (the help page is built).
- Terms of Service: the privacy policy now covers the app; the Terms say nothing about it yet. A sentence that
  quote requests opened from an assistant are the user's own requests may be worth adding.
