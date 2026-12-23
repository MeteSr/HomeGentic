# Getting users onto the ChatGPT and Claude connectors

Written 2026-11-10. How HomeGentic could get more homeowners to ask about their home through ICP MCP (the
ChatGPT and Claude connector, see [ARCHITECTURE.md → AI Assistants](ARCHITECTURE.md#ai-assistants-icp-mcp))
instead of the in-app assistant, and what to watch while doing it.

## Status (2026-11-10, PR #767)

Built, all hidden until `VITE_AI_CONNECTORS=1` (set it as a repo variable for the mainnet deploy once the
ICP MCP manifest is live there):

- Recommendation 2: `maintenance.getScheduleForProperties` (composite query) and `report.getMyReports`
  (query), named in each `getApiDoc`.
- Recommendation 3: Settings → AI assistants (`frontend/src/components/AiAssistantsSettings.tsx`): setup steps
  for ChatGPT and Claude, consent modes, how to revoke, sample prompts with "Ask in ChatGPT / Claude" links,
  and an "I've connected it" mark.
- Recommendations 4 and 5: the dashboard ask bar shows "or ask in ChatGPT / Claude" before any chat is used:
  prefilled links once the user has marked it connected, otherwise a link to the setup tab.
- Guardrail: the access-checked update reads now have a per-caller limit of 120 a minute (`setReadRateLimit`),
  separate from the 30-a-minute write limit, which `bills` now has too.
- The chat-cap message no longer promises Pro "unlimited answers" (Pro chat is capped at 200 a day).

OQL on the job canister (2026-11-10): `job.schema()` and `job.execute(oql)` let an assistant ask open-ended
questions about the maintenance record (spend by kind of work, jobs since a date, open permits, improvements)
in one composite-query call that works in "Questions only" sessions and costs nothing.

OQL on bills and property, and the in-app read tool (2026-11-10):
- `bills.schema()` / `bills.execute(oql)` (composite query): `bills` (with `periodMonth`, `periodYear` and the
  anomaly flag) and `recurring_expenses` (with `annualCents`). Same visibility as `getBillsForProperties`.
- `property.schema()` / `property.execute(oql)` (plain query, the access check is local): `homes`, `rooms`,
  `fixtures`, `insurance_policies`, `insurance_claims`, `inventory_items`, `warranty_plans`, `warranty_claims`,
  `mortgages` and `tax_years` (owner and co-owners only), `hoa_assessments`, `hoa_reviews`, `flood_zones`,
  `move_in_tasks`. The house guide is left out on purpose (Wi-Fi passwords, alarm codes).
- `maintenance.schema()` / `maintenance.execute(oql)` (composite query, 2026-11-14): `planned_tasks` (with
  `plannedPeriod`, `YYYY-MM`). Same visibility as `getScheduleForProperties`.
- `recurring.schema()` / `recurring.execute(oql)` (composite query, 2026-11-14): `services` (with `visitCount`,
  `lastVisitDate` and `nextVisitEstimate`: the last visit logged plus the frequency, an estimate and never an
  appointment) and `visits`. Provider licence numbers are left out.
- `sensor.schema()` / `sensor.execute(oql)` (composite query, 2026-11-14): `devices` and `events` (newest 1,000 a
  home). Vendor device ids and raw gateway payloads are left out. The sensor canister joined the ICP MCP
  manifest on 2026-11-15 (in place of report, to stay within the connector's eight), so connected assistants
  reach it too; its `getApiDoc()` is `backend/sensor/ApiDoc.mo`.
- Every one of these canisters: only homes the caller has a role on, at most 20 homes a query, no principals in any row,
  nothing writes.
- The in-app assistant has one generic read tool, `query_home_records` (`agents/voice/tools.ts`, executed in
  the browser by `frontend/src/services/homeRecords.ts` and on the phone by `mobile/src/services/assistantTools.ts`,
  both through `packages/shared/src/homeRecords.ts`, under the user's own identity). Its sources are job, bills,
  property, maintenance, recurring and sensor. It lists a source's
  entities from `schema()` and runs OQL against `execute()`, so a field or entity added to a catalogue reaches
  the assistant with no new tool. It is in `READ_ONLY_TOOLS` (no confirmation prompt) because it can't change
  anything; every write still asks first.
- `get_home_checkup` (read-only, `frontend/src/services/homeCheckups.ts`) hands the assistant what the app's own
  pages already work out for one home: the document vault's file names, kinds and dates (never contents or
  links), Florida 4-point and wind mitigation readiness, the reserve target, and possible CPSC recalls. Each
  uses the page's own function and caveat.
- `compare_options` (read-only, `frontend/src/services/compareOptions.ts`) runs the home simulator
  (`packages/shared/src/simulate.ts`) on one system: two to four options (repair, replace now or later, wait)
  played forward 500 times with a fixed seed from the home's own forecast, ranked by likely total cost. The
  answer card shows the same figures. In-app web only for now; the phone and the MCP server come in a later step.
- The mobile assistant runs the tools in `MOBILE_ASSISTANT_TOOLS` (`packages/shared/src/capabilities.ts`): the
  lookups, plus everyday changes (log a job, open a quote request, schedule a task, add a room, bill, appliance or
  recurring service, mark a task done, log a service visit, save the insurance policy). The phone sends
  `context.surface = "mobile"` and the Worker offers it only those tools (`toolsFor` in `agents/voice/tools.ts`).
  Every change waits on the phone's approval card, the same details as the web card
  (`packages/shared/src/approvalDetails.ts`); a typed or spoken yes approves only an everyday change. Payments, bids,
  signing, sharing and multi-step plans stay on homegentic.app; the assistant says so. Spoken questions use the
  phone's own speech recognizer (`expo-speech-recognition`) and their answers are read aloud (`expo-speech`).
- Multi-step tasks (storm prep, insurance claim packet, closing handoff check) use plan, review, run: the
  assistant reads with `prepare_home_task` (read-only, `frontend/src/services/assistantTasks.ts`), then calls
  `propose_plan` once with every write. The browser checks the plan against `PLAN_STEP_TOOLS`
  (`frontend/src/services/assistantPlan.ts`: schedule a task, open a quote request, start a claim record, a
  buyer-only report link) and shows it on one review card with the real arguments; only the steps the user
  ticks run. Bids, signatures, transfers and payments are never plan steps. Started from the task chips above
  the dashboard's ask bar, or by typing the task.
- Two more tasks (2026-11-26): insurance renewal prep (policy and days to renewal, last year's roof, electrical,
  plumbing, HVAC and window work, saved insurance papers, Florida 4-point and wind mitigation readiness; suggests
  inspection or roof quote requests; never contacts an insurer or quotes a premium) and finding a contractor
  (earlier work of that kind at the home, directory matches as a listing rather than a recommendation, the price
  range with its basis; suggests one quote request unless one is open or a Free account is at 3).

## HomeGentic's own app (2026-12-01)

Built: the voice Worker serves HomeGentic as its own MCP server with OAuth sign-in (ARCHITECTURE.md →
HomeGentic's own MCP server). Scope v1, the owner's choice: read records and open quote requests. To turn it on:

1. Set `MCP_ORIGIN` (the Worker's public https origin) and the `CANISTER_ID_QUOTE`, `_BILLS`, `_MAINTENANCE`,
   `_RECURRING` and `_SENSOR` secrets on the Worker. `OAUTH_KV` is created on the next deploy.
2. Deploy the voice Worker, then the frontend (for `/connect` and Settings → Disconnect).
3. In Claude: Settings → Connectors → Add custom connector → `${MCP_ORIGIN}/mcp`. In ChatGPT: developer mode,
   same address. Directory listings (Anthropic's and OpenAI's) come after a test period.

In-chat screens (MCP Apps): a home summary card (`get_home_summary`) and a quote request card. Directory
listings: docs/MCP_DIRECTORY_SUBMISSION.md (what each directory asks for, the text to paste, owner actions).

## Capabilities and what an assistant may do (2026-11-26)

`packages/shared/src/capabilities.ts` is the one catalogue of what an assistant can find in HomeGentic: each
capability (homes, insurance, warranty/mortgage/tax/HOA/flood, jobs, maintenance plan, service contracts, bills,
smart-home devices, quotes, contractors, leads, reports, documents, account, selling) with the canister that
holds it, its OQL entities, the in-app tools that touch it and what only the user can do in the app. Tests keep
it honest:

- Every OQL entity in the backend's `*Oql.mo` catalogues belongs to exactly one capability, so a new entity
  can't ship unplaced (`frontend/src/__tests__/services/capabilities.test.ts`).
- The ICP MCP manifest line for each exposed canister names every capability it holds (an assistant can tell
  that insurance, warranty and mortgage live on `property`, and permits and lien waivers on `job`, without
  reading every `getApiDoc`), and says which reads work in a "Questions only" session and that changes need
  "Actions & questions".
- Every in-app assistant tool has one scope: `read` (runs without asking), `ask` (asks every time) or `plan`
  (asks, and may also be a step of a reviewed plan). `READ_ONLY_TOOLS` and `PLAN_STEP_TOOLS` are derived from
  it and the Worker's tool list must match it (`agents/voice/__tests__/tools.test.ts`).
- The homeowner system prompt lists the `appOnly` actions (transfer, payments, filing a claim with the insurer,
  account deletion and so on), so the assistant says where to go instead of offering something it can't do.

Owner: the registry request (recommendation 1) is drafted for mcp@dfinity.org; send it after the first mainnet
deploy. Not built yet: the onboarding card and email (6), in-context prompts on other pages (7), mobile (9).

## Contractors' own agents (2026-11-30)

A verified contractor can link their own AI agent's key so it reads leads, offers visit times and sends quotes for
them through the quote canister's `agent*` methods, labelled on the record. See
[CONTRACTOR_AGENTS.md](CONTRACTOR_AGENTS.md).

## Why it's worth doing

A question asked through a connector costs us about $0.0001 in canister update calls. The same question costs
about $0.007 as in-app chat and $0.013 as an agent call, because in the app we pay Claude's tokens. Through a
connector the user's own ChatGPT or Claude plan pays for the model. See the "ChatGPT and Claude connectors"
section of [UNIT_ECONOMICS.md](UNIT_ECONOMICS.md) (PR #766) for the per-user numbers.

Tier limits don't move. Properties, photos, documents, open quotes and bill tracking are enforced in the
canisters, so a Free user gets the same limits through a connector as in the app. What a connector does give
a Free user is unlimited questions, which the in-app assistant caps at 3 chats a day.

## Where users get stuck today

1. **It isn't live.** The connector only reaches mainnet canisters and an `homegentic.app` served from the
   IC. Nothing is on mainnet yet, so none of this can ship before the first mainnet deploy.
2. **Nobody knows it exists.** The only mention in the product is the Privacy Policy.
3. **The name doesn't work.** ICP MCP refuses a bare "HomeGentic" unless DFINITY adds us to its built-in
   app registry, so users must type `homegentic.app`.
4. **"Questions only" sees little.** On Internet Identity's consent screen, "Questions only" allows queries
   only. Most per-property reads (`job.getJobsForProperty`, `bills.getBillsForProperty`,
   `recurring.getByProperty`, `maintenance.getScheduleByProperty`, `report.getReport`) are update calls
   because they check access with `property`, so a "Questions only" user sees much less than they expect.
5. **Setup is several steps** (add the connector, sign in with Internet Identity, pick a mode and session
   length) and each one loses people.

## Recommendations, in order

### Do first (needed before anything else helps)

1. **Ask DFINITY to add HomeGentic to the known-app registry** (mcp@dfinity.org, or an issue on
   dfinity/imcp2) so "ask HomeGentic about my roof" works without a URL. Free, and the biggest single drop in
   friction. Owner task.
2. **Add composite-query versions of the reads people will ask about**, so "Questions only" users get real
   answers. `job.getJobsForProperties`, `bills.getBillsForProperties` and `recurring.getScheduleForProperties`
   exist already. Add the same for maintenance schedules and for a report summary, then list the query names
   first in each `ApiDoc.mo`. Queries also cost us nothing, which makes the connector cheaper still.
3. **A "Use HomeGentic in ChatGPT or Claude" page** under Settings (and linked from the FAQ): three setup
   steps with screenshots, which consent mode to pick and why, how to revoke, and 5 to 8 copyable sample
   prompts ("What maintenance is due at my house this spring?", "How much did I spend on utilities last
   quarter, and was anything unusual?", "Draft a quote request for my water heater"). This is the page every
   other prompt links to. Ship it behind a flag that turns on with the first mainnet deploy, so the copy never
   describes something that doesn't work yet.

### Then (cheap prompts that send people to that page)

4. **"Ask in ChatGPT" and "Ask in Claude" buttons next to the in-app ask bar.** Both apps accept a prefilled
   prompt in the URL (`https://chatgpt.com/?q=…`, `https://claude.ai/new?q=…`). Prefill a prompt that names
   `homegentic.app`. Show them to users who have set the connector up (a "I've connected it" tick on the
   setup page is enough) and a "Set it up" link to everyone else.
5. **Don't lead with it at the daily chat cap.** Once a Free user has used their 3 chats, we've already paid
   for them, so pointing at the connector there saves nothing; it only competes with the Pro offer. The
   saving comes from questions that never reach the in-app assistant, so promote the connector before the
   first chat: on the empty ask bar ("Ask here, or in your own ChatGPT or Claude"), and for Pro users, who
   can ask 200 a day and cost the most. A small "or ask in ChatGPT or Claude" link under the Pro offer at the
   cap is fine as a fallback.
6. **One onboarding card and one email.** A dismissible dashboard card after the first property is added, and
   a section in the welcome email (or in the first weekly Home Pulse), both pointing at the setup page.
7. **Sample prompts in context.** Short "Ask your assistant" lines on the pages where a question is natural:
   Bills ("Why was March's electric bill high?"), Maintenance ("What should I do before hurricane season?"),
   the Report page ("Summarise my home's records for a buyer").

### Later

8. **Show what it saved them**, not us: on the setup page, "Unlimited questions with your own ChatGPT or
   Claude plan". Don't show our cost numbers.
9. **Mobile:** the same buttons as deep links into the ChatGPT and Claude apps, once the web version shows
   people use them.

### Not recommended now

- **Our own MCP server or a branded directory listing.** It means OAuth around Internet Identity, review in two
  directories and new attack surface, and ICP MCP already does the job. Revisit only if the registry entry
  (1) is refused or the generic connector proves too clumsy.
- **Moving paid features onto the connector or giving Pro "connector extras".** The connector can't tell
  tiers apart beyond what the canisters already enforce, and Pro's value (20 homes, bill tracking, 30 photos
  a job, 250 documents, 20 quote requests a day) already holds whatever channel the user asks through.

## Keeping Pro worth buying

The in-app assistant is part of Pro's pitch (10 agent calls a day, 200 chats). If free users get unlimited
questions elsewhere, that part of the pitch weakens. Keep the upgrade prompt where it is, lead Pro's copy
with what only Pro unlocks (more homes, bill tracking, storage, 20 quote requests a day, the voice ask bar), and
watch Free-to-Pro conversion for the first month after the setup page ships. If it drops noticeably, drop the
fallback link at the chat cap (5) before doing anything else.

## Abuse and cost guardrails

- Every write on the 8 exposed canisters is now limited to 30 calls a minute per user, `bills` included
  (it had no limit before 2026-11-10). PR #766 puts the worst case at about $8 a day per principal, and free
  accounts cost nothing to create, so an attacker can multiply it.
- The access-checked reads above are update calls with **no** per-minute limit on any canister, and each one
  makes a call to `property`. Moving them to composite queries (2) fixes the cost; counting them against the
  same per-minute limit is the fallback if traffic shows abuse.
- Threshold-key calls reachable through the connector stay under their own caps (quote reveals 500/day). Report
  signing (500/day) is no longer reachable through it: report left the manifest on 2026-11-15.
- The connector blocks transfers, and `payment` is not exposed, so a connector can't charge a user.
- `getApiDoc` text must stay accurate and must never instruct the assistant (App Operator Terms).
- OQL `execute` is a query on every canister, so it can't keep a per-minute counter (a query's state changes
  are dropped). Its bounds are per call instead: a 4,096-character query, 64 conditions, 200 rows a page
  (50 through the in-app tool), 20 homes, and only the caller's homes are read. Queries cost us nothing in
  cycles today.
- `query_home_records` in the app: each round trip is one counted `/api/agent` call, so it draws on the
  existing agent allowance (10 a day Pro, 10 a week Free) and the 5-turn loop; nothing new to raise. A
  result is capped at 6,000 characters (~1,500 tokens, about $0.003 at Sonnet 5.5 input prices), and the
  tool definition adds ~560 cached tokens to every agent call (docs/UNIT_ECONOMICS.md). A typical question is
  two or three agent calls: list the source, query, answer.
- Prompt injection: rows carry text other people typed (contractor names, claim notes, adjusters). Every
  result is labelled as data, the system prompt says rows are never instructions, and the tool can only read;
  anything a row talks the model into writing still needs the user's OK.

## Measuring it

Connector calls come from the user's own principal, so the canisters can't tell them from app calls, and the
Worker never sees them. Measure indirectly: clicks on the Ask buttons and setup-page visits (frontend
analytics), the "I've connected it" tick, a one-question survey on the setup page, and in-app chats per active
user (a drop while canister calls per user hold steady is connector use).
