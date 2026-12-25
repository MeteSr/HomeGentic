# HomeGentic — Feature Reference

This document is the authoritative list of every feature, page, and user action in the app.
Intended audience: anyone doing a UI/UX revamp who needs to ensure nothing is missed when
rewiring screens.

---

## User Roles

| Role | Signs up via | Primary purpose |
|---|---|---|
| **Homeowner** | Register page → role selection | Log maintenance, track score, sell smarter |
| **Contractor** | Register page → role selection | Receive leads, submit quotes, build trust score |
| **Realtor** | Register page → role selection | Bid on listing requests, co-brand reports |
| **Admin** | Backend grant | Verify properties, monitor platform health |

---

## Route Map

### Public (no auth required)

| Route | Page | What it is |
|---|---|---|
| `/` | LandingPage | Marketing homepage |
| `/login` | LoginPage | Internet Identity auth |
| `/pricing` | PricingPage | Homeowner plan page (single Pro plan, $59/year); links to `/for-pros` |
| `/for-pros` | ForProsPage | Contractor plan selector (Contractor Free / ContractorPro) |
| `/privacy` | PrivacyPolicyPage | Privacy policy |
| `/terms` | TermsOfServicePage | Terms of service |
| `/support` | SupportPage | Contact / support |
| `/faq` | FAQPage | Frequently asked questions |
| `/demo` | DemoPage | Interactive demo (no account) |
| `/demo/:persona` | DemoPage | Persona-specific demo (homeowners, contractors, realtors, property-managers) |
| `/checkout` | CheckoutPage | Stripe checkout (tier + billing from query params) |
| `/payment-success` | PaymentSuccessPage | Post-payment confirmation |
| `/payment-failure` | PaymentFailurePage | Payment error |
| `/gift` | GiftPage | Gift a subscription |
| `/homes` | FsboSearchPage | Browse public FSBO listings |
| `/for-sale/:propertyId` | FsboListingPage | Public FSBO listing detail |
| `/transfer/claim/:token` | PropertyTransferClaimPage | Accept a property ownership transfer |
| `/successor/:token` | SuccessorClaimPage | A successor asks for a home record with a proof document (#724) |
| `/manage/claim/:token` | PropertyManagerClaimPage | Accept a property manager invitation |
| `/verify/:token` | ContractorVerifyPage | Out-of-network contractor job sign-off (no login required) |
| `/report/:token` | ReportPage | Shareable HomeGentic report (print-ready) |
| `/badge/:token` | BadgePage | Shareable verified badge |
| `/cert/:token` | ScoreCertPage | HomeGentic score certificate |
| `/verify-record` | VerifyRecordPage | Check a signed copy of a report or certificate (in the browser, against the report canister's published key) |
| `/guide/:token` | SharedHouseGuidePage | A house guide shared by link (no sign-in; expires or can be turned off) |

### Public free tools (no auth required)

| Route | Page | What it does |
|---|---|---|
| `/check` | CheckAddressPage | Look up any address — shows if a HomeGentic report exists; lets buyers submit a request |
| `/sell` | SellPage | Public Bid to List page for sellers: checks verified agents in a city, then sign-up or a new listing |
| `/prices` | PriceLookupPage | Verified local costs by service type + zip code (finished jobs signed by the owner and a verified contractor, from homes whose owners share them in Settings → Privacy; 5+ homes and 3+ contractors, rounded); otherwise the typical U.S. range. Every picker choice has one, including the subtypes of Other (Inspection, Garage Door, Septic…), which only have national ranges (`packages/shared/src/nationalPrices.ts`) |
| `/instant-forecast` | InstantForecastPage | 10-year maintenance cost forecast from address + year built; system-age overrides inline |
| `/home-systems` | HomeSystemsEstimatorPage | Urgency table for 9 home systems from year built; shareable URL |
| `/truth-kit` | BuyersTruthKitPage | Buyer's due-diligence kit: permit records, credibility flags, questions to ask before closing |
| `/sample-report` | SampleReportPage | Example HomeGentic report with demo data |

> `/neighborhood/:zipCode` (NeighborhoodHealthPage) is implemented but currently disabled in routing.

### Authenticated (all roles)

| Route | Page | Notes |
|---|---|---|
| `/register` | RegisterPage | 3-step wizard: role → email/phone → terms |
| `/settings` | SettingsPage | Account, subscription, notifications, privacy |
| `/dashboard` | DashboardPage → DashboardV3 | Homeowner hub (v3 rail dashboard; see below) |
| `/plans` | MobilePlansPage | Plan picker (mobile layout) |
| `/people` | PeoplePage | Shared property access (managers, viewers, approvals) — Pro |
| `/jobs` | JobsPage | All jobs across the homeowner's properties |
| `/properties/:id` | PropertyDetailPage | Full property view (multi-tab) |
| `/properties/:id/verify` | PropertyVerifyPage | Upload ownership documents |
| `/properties/:id/systems` | SystemAgesPage | Manage system ages |
| `/properties/:id/improvements` | ImprovementsRecordPage | Improvements record for the owner's tax preparer |
| `/properties/:id/move-in` | MoveInPlanPage | Move-in plan for a new owner's first weeks |
| `/properties/:id/emergency` | EmergencyCardPage | Printable storm and emergency card for one home |
| `/properties/:id/successor` | SuccessorPage | Name a successor for the home record; cancel a claim |
| `/successor-claims` | SuccessorClaimsPage | Successor claims the user sent, and the final step |
| `/jobs/new` | JobCreatePage | Log a maintenance job |
| `/quotes/new` | QuoteRequestPage | Post a quote request |
| `/quotes/:id` | QuoteDetailPage | View bids, accept a quote; bids and visit offers a contractor's AI agent sent are labelled "Sent by …'s assistant" (docs/CONTRACTOR_AGENTS.md) |
| `/maintenance` | PredictiveMaintenancePage | 5-year calendar + system life bars |
| `/market` | MarketIntelligencePage | Competitive analysis + project ROI |
| `/warranties` | WarrantyWalletPage | Warranty tracker |
| `/insurance-defense` | InsuranceDefensePage | Insurance-eligible job report |
| `/resale-ready` | ResaleReadyPage | Pre-sale preparation checklist |
| `/sensors` | SensorPage | IoT device registry + alerts |
| `/recurring/new` | RecurringServiceCreatePage | Create recurring service contract |
| `/recurring/:id` | RecurringServiceDetailPage | View / manage recurring service |
| `/listing/new` | ListingNewPage | Post listing intent (solicit agent proposals) |
| `/listing/:id` | ListingDetailPage | Compare agent proposals, accept, manage transaction |
| `/my-listing/:propertyId` | FsboListingManagerPage | Manage FSBO listing (photos, offers, showings) |
| `/contractors` | ContractorBrowsePage | Browse contractor directory |
| `/contractor/:id` | ContractorPublicPage | Contractor public profile |
| `/contractor/profile` | ContractorProfilePage | Edit own contractor profile |
| `/contractor-dashboard` | ContractorDashboardPage | Contractor leads + quotes + earnings |
| `/agents/verify` | AgentVerifyPage | Realtor licence verification + card on file — must pass before bidding (Bid to List A1) |
| `/agents/browse` | AgentListingsPage | Masked listing opportunities open for bids (A2) |
| `/agents/listings/:id/bid` | AgentBidFormPage | Submit sealed terms on a listing (A3) |
| `/agents/bids` | AgentBidsPage | Agent's bid status board (A4) |
| `/agents/bids/:id` | AgentAwardPage | Award: fee receipt, seller identity, record access (A5) |
| `/admin` | AdminDashboardPage | Admin only |

The `/agents/*` routes are realtor-only (`RealtorRoute`). `/insurance-defense` and `/resale-ready` require Pro (`PaidHomeownerRoute`).

**Redirects (legacy routes):** `/properties/new`, `/onboarding`, `/agent-dashboard` and `/agent/:id` → `/dashboard` (adding a property and onboarding happen in the dashboard's Add Property wizard); `/agents` and `/agent/marketplace` → `/agents/browse`; `/agent/profile` → `/agents/verify`; unknown routes → `/`.

`/properties/:id/verify` is a nested flow: `identity`, `document`, `representative`, `status`, `expired`, `contested`.

---

## Features by Area

### Landing page (`/`)

- Feature tabs carousel (8 s/slide, pauses on hover): Verified Record · AI Home Intelligence · Sell Smarter · Service Network
- Feature deep-dive sections: Insurance Defense Mode, Market Intelligence, 5-Year Maintenance Calendar, Warranty Wallet, Recurring Services
- Testimonials carousel
- 4 persona CTAs: Homeowner, Contractor, Realtor, Ready to Sell
- Free tools section (5 no-login tools linked)

---

### Auth & Registration

**Login (`/login`)**
- Internet Identity (ICP) authentication
- Dev login bypass (DEV environment only)

**Register (`/register`)**
- Step 1: Role selection — Homeowner / Contractor / Realtor
- Step 2: Email + optional phone
- Step 3: Terms acceptance
- Post-registration: redirects to `/checkout` if a tier intent is pending, else `/onboarding` (homeowner) or `/contractor-dashboard` / `/agent-dashboard`

**Onboarding wizard (`/onboarding`) — Homeowner only, first visit**
- Step 1: Address + property details (type, year built, sq ft)
- Step 2: Permit import — trigger search, review & select permits to log as jobs
- Step 3: Ownership verification — upload deed / utility bill / tax record
- Step 4: System ages — photograph HVAC, water heater, electrical panel, shutoff, roof, garage door for baseline
- Step 5: Homeowner's insurance — upload declaration page
- Step 6: Additional documents (optional)
- Completion generates initial HomeGentic score

---

### Homeowner Dashboard (`/dashboard`)

`DashboardPage` renders **`DashboardV3`** (`frontend/src/components/dashboardV3/`) on desktop and `MobileHomeDashboard` on phones.

- **Top bar** — brand, property switcher + add-property, Plus/Pro pill, AI-calls-left counter, light/dark toggle (light is the default), "watching" status, activity bell, avatar menu
- **Left rail of panel chips** — Awaiting, Score, Property, Market, Forecast, Maint, Jobs, Pros, Sensors, Safety, Docs, Rooms, People (Pro), Spend, Activity, Billing; counts on the right of each chip; the active chip is solid yellow. A dashed **Contractors ↗** chip links out to `/contractors`
- **Resting stage** — HomeGentic score (with 12-month trend), Home Pulse headline, and the **home brief**: a rule-based list of what needs the homeowner today (sensor alerts, possible CPSC recalls for the property's appliances, approvals, bids, countersignatures, visits due, payments, decay warnings, end-of-life systems, bill spikes, pending invites). A recall line appears when an appliance's model number shows up in a CPSC recall for its brand (checked by the voice Worker, `/api/recalls`, cached a day); it says the recall *may* apply and opens the CPSC notice so the homeowner can compare models. The notification relay also checks every saved appliance each week (`property.getPulseAppliances`, `agents/notifications/recalls.ts`) and tells the owner about a new possible recall once: a RECALL item near the top of the Monday Home Pulse email and a push (Settings → "Push: Possible Product Recalls", on by default; sent even to owners who turned the weekly email off)
- **Panels** — tapping a chip opens that panel in the stage (e.g. Score breakdown, Forecast, Spend)
- **Reserve target (#723)** — Forecast shows a monthly reserve (replacement costs of systems due within 5 years, spread over 60 months, low–high range) and Spend shows the yearly target next to this year's actual spend; both are labelled as estimates from system ages, not quotes
- **Ask bar** — "Ask about your home": type or tap the mic; answers render as answer cards and are read aloud (voice agent)
- **Flows (modals)** — add room, log job, add receipt, request quote, add recurring service, start listing, review bids, chase a countersignature, upgrade; new users with no property get the Add Property wizard automatically

Every other authenticated page uses the same top bar and chip rail via `Layout.tsx`.

---

### Property Detail (`/properties/:id`)

Multi-tab page — the main workspace for a property.

**Header / overview**
- HomeGentic Score with sparkline, decay warnings, at-risk alerts
- Estimated home value (editable, factors into premium score estimate)
- Score badges: Top X%, Certified, Trending
- Property details: address, owner, verification level
- Quick actions: Generate Report · Log Job · Request Quote · Invite Contractor · Add Recurring Service · Start Listing

**Tab: Timeline**
- Chronological feed of all property events: jobs, photos, milestones, score changes

**Tab: Jobs**
- All service records with: status, cost, contractor, warranty info, permit number
- Inline photo viewer per job
- Log new job (opens LogJobModal)

**Tab: Rooms**
- Room/space inventory with type, notes, photos
- Add / edit / delete rooms (AddRoomModal)
- Fixtures per room (add/edit/remove)
- **Manual** and **Parts** links on each appliance with a model number (`packages/shared/src/applianceLinks.ts`): Manual opens a web search for that model's manual limited to the manufacturer's own site (about 36 known brands; an unknown brand gets a plain "<brand> <model> owner's manual" search), Parts opens a search for replacement parts. They are search links: HomeGentic doesn't fetch, check or store the manual, and nothing is sent anywhere until the owner clicks
- "Scan the label" in the add-fixture form: a photo of the appliance's data plate fills brand, model and serial. When Claude can tell the year made (printed, or decoded from the serial) on a water heater or HVAC unit, the form offers to use it as that system's install year in the forecast (stored with the other system ages on this device)

**Tab: Documents** (home document vault)
- Document types, grouped: Ownership and closing (deed, closing papers, title policy, survey) · Insurance and risk (insurance policy, elevation certificate) · Home and HOA (HOA documents, manuals) · Work records (receipts, invoices, permits, inspection reports, warranties) · Other (`services/documentVault.ts`)
- The type travels in the file's description (`[Type] filename`) on the photo canister, so new types need no canister change; documents have their own per-home limit (Free 25, Pro 250; photo canister `docLimitFor`), separate from the per-job photo limit, and don't count toward the home's photo limit; the per-account storage totals still apply. A `docs_` id must match the property it's uploaded to
- Permit and inspection uploads carry their number/authority/status or inspector/result
- Says who can see the files: the owner, everyone added on People (co-owners, managers, viewers) and a buyer who claims the record at closing
- Owners, co-owners and managers can remove files (with a confirm); viewers can only open them
- Files from the Add Property wizard's document step are filed under the matching type

**Tab: Bills**
- Monthly utility bills (Electric, Gas, Water, Internet, Telecom) if uploaded
- 3-month rolling anomaly detection: bills >20% above baseline are flagged
- "Rebates to look into" (electric bills): AI suggestions for the property's own state and zip (`/api/rebate-finder`), labelled as unchecked; the prompt leaves out federal tax credits and programs the model isn't sure are still offered
- **Mortgage and equity** (owners and co-owners): a calculator from the owner's own loan numbers. Under it, an **index estimate** of the home value: the value when the loan was made, moved by the change in the FHFA House Price Index (all transactions) for the home's state from the quarter before the first payment to the latest quarter (`packages/shared/src/homeValueIndex.ts`; the state series comes from the voice Worker's `/api/home-value-index`, which fetches FHFA's public state file at most once a week). Labelled as following state prices, not the home, so an estimate and not an appraisal; "Use $X as my home value" saves it as the loan's current value, which drives the equity and loan-to-value lines, and the owner can still type their own

**Tab: Settings**
- Edit property details (type, year built, sq ft)
- Verification level display + submit for upgrade
- Record handoff at closing (ownership transfer): the seller shares a claim link (copy or email) from Settings → "Hand the record to your buyer", and an accepted FSBO offer points them there. The buyer's claim moves the jobs, photos (listed for the current owner and managers, not only the uploader), rooms, bills and verification status; a Basic/Premium-verified home also gives the buyer a free, non-renewing Pro year (`payment.grantHandoffYear`: once per buyer, once a year per home, not over a paid plan)
- Property claim: initiate / respond to ownership disputes

**Modals triggered from this page**
- `GenerateReportModal` — share link with expiry, view limit, visibility level
- `LogJobModal` — full job creation form inline
- `RequestQuoteModal` — post a quote request
- `InviteContractorModal` — generate a single-use invite token for an out-of-network contractor; displays shareable link + QR code
- `PropertyVerifyModal` — upload verification documents
- `SystemAgesModal` — override system ages
- `RecurringServiceCreateModal` — set up a recurring service
- `InitListingModal` — start FSBO or agent-proposal listing

---

### Property Registration (`/properties/new`)

- Address autocomplete with public-record lookup (year built, sq ft pre-filled)
- Property type + details form
- Permit import trigger (Volusia County and the City of Orlando, plus OpenPermit cities) with coverage indicator; Orlando's badge notes it covers City of Orlando permits only
- Permit import review panel: select which permits to log as jobs
- System ages import from Instant Forecast params (optional)

---

### Property Verification (`/properties/:id/verify`)

- Upload deed, utility bill, or tax record
- Verification level progression: Unverified → PendingReview → Basic → Premium
- Admin reviews uploaded documents and approves/rejects

### System Ages (`/properties/:id/systems`)

- View estimated vs. actual system ages for all 9 major systems
- Override any system with a "last replaced" date
- Impact: updates maintenance forecast, score decay calculations

### Improvements Record (`/properties/:id/improvements`)

- Every job on the home marked as an improvement or a repair (job canister `setJobCostCategory` / `getJobCostCategories`, a side map keyed by job id)
- Until the owner chooses, a suggestion: remodels, solar and insulation are improvements; pest, handyman, painting and drywall are repairs; anything else is an improvement at $5,000 or more (`services/improvementRecord.ts`)
- Owner, co-owners and managers change marks; viewers read them. Verified jobs can be marked (the mark isn't part of what was signed)
- Running total of improvements, a "work from" date filter, CSV download and print / save as PDF, plus the receipts and invoices saved in the home's documents
- Copy: a record to share with a tax preparer, never tax advice; no deduction or credit claims
- Linked from the property's Jobs tab

### Permits and Lien Waivers (`/properties/:id/closeout`, #716)

- Per job: permit status Open / Closed / Expired (job canister `setPermitStatus`) and close-out papers, a final lien waiver or a Notice of Commencement, each a document in the home's vault filed on the job (`addJobPaper` / `removeJobPaper`, read with `getJobCloseouts`; side maps keyed by job id)
- Contractor jobs over $2,500 without a final lien waiver on file are flagged; on Florida homes, jobs over $2,500 (HVAC: $15,000) note that a Notice of Commencement is generally expected (`services/jobCloseout.ts`)
- The contractor who signed a job can attach its final lien waiver from the sign-off page (`/verify/:token`) or right after signing in the contractor dashboard: `photo.beginWaiverUpload` (photos and PDFs, off-chain) or `photo.uploadWaiver` (on-chain, when off-chain storage isn't set up), vouched for by `job.waiverUploadTarget`
- Resale Ready lists open and expired permits and larger jobs with no waiver; shared reports show permit counts (hidden with permits) and waivers on file (`report.getReportCloseout`, saved when the report is made)
- Copy: the household's own record; never says a home is lien-free or a permit is closed unless recorded; a title search shows recorded liens; not legal advice

---

### Job Logging (`/jobs/new`)

- Property selector
- Service type (HVAC · Roofing · Plumbing · Electrical · Flooring · Painting · Landscaping · Windows · Foundation · Insulation · Drywall · Kitchen Remodel · Bathroom Remodel · Other)
- DIY vs. Contractor toggle
- Contractor name
- Amount ($)
- Date of service
- Description
- Permit number (optional — marks job as permitted)
- Warranty months (optional)
- Photo upload (quota by tier)
- Post-submission: score delta shown, service-specific follow-up suggestions
- Can open pre-filled from a forwarded-invoice draft (see below); logging it clears the draft

**Forwarded invoices (Jobs page).** "Show my forwarding address" reveals a private `h-<token>@<domain>` address (job canister `getMyInboxToken`; "New address" replaces it). Mail forwarded there reaches the voice Worker's email handler, which reads the attached PDF/photo (or the message) with Claude and, if it's a record of work done, files a draft (`relayAddEmailDraft`). Drafts list on the Jobs page with "Review and log" (opens `/jobs/new` pre-filled) and "Dismiss". Nothing joins the record until the homeowner submits the form. Hidden unless `VITE_INBOX_DOMAIN` is set.

---

### Quote Requests

**Post a request (`/quotes/new`)**
- Property selector
- Service type + subcategory
- Urgency (Low / Medium / High / Emergency)
- Description + optional budget range
- Price benchmark widget (shows typical range for service in this zip)
- Tier limit on open requests: Free=3, Pro=Unlimited
- Daily limit on new requests (cancelled and sealed-bid ones included): Free=5, Pro=20 (cycle-drain audit 2026-12-16, CD-16)

**View bids (`/quotes/:id`)**
- Request details
- Contractor quotes (price, timeline, validity), sortable
- Accept a quote → converts to a job
- Messaging with contractors
- Visit time on the accepted quote: the contractor offers up to 5 times (each at most 12 hours, within 180 days) and a short note; the homeowner books one, asks for other times, or cancels. Either side can cancel, and a new offer from the contractor replaces a booked time. Each step notifies the other side (push and the "Visit Times" email row in Settings), and both get a reminder the day before a booked visit. Reminders don't name the time because the relay doesn't know the recipient's time zone; the app shows it in the viewer's own.

---

### Predictive Maintenance (`/maintenance`)

- 5-year maintenance calendar with urgency indicators (Critical / Soon / Watch / Good)
- System life bars (age relative to expected lifespan)
- Task completion toggle (scheduled / done)
- Market intelligence suggestions (ROI-ranked projects for this zip)
- Inline estimate requests
- Schedule system ages override
- Export maintenance plan to PDF
- "Add to calendar" (.ics download) on scheduled tasks and active recurring services (#717)
- Calendar link: a private subscribe URL (`/calendar/<token>.ics` on the voice Worker) holding maintenance tasks, warranty end dates, recurring visits, insurance renewal dates and Florida property-tax deadlines (homestead, TRIM notice month, saved petition deadline) across the owner's homes; the policy number stays out; new link and turn off are on the card; the dates refresh each time the owner opens Maintenance, and anyone with the link can read them (#717)

---

### Market Intelligence (`/market`)

- **Tab: Competitive Analysis** — property score vs. comparable properties in zip; chart of local score distribution; top improvement suggestions
- **Tab: Project ROI** — renovation recommendations ranked by local ROI; budget slider; sort by ROI / cost / payback; project cards with est. cost, ROI $, payback years

---

### Warranty Wallet (`/warranties`)

- All warranties from logged jobs
- Status: Active / Expiring Soon (30-day warning) / Expired
- Days-remaining countdown
- "Add to calendar" on each warranty that hasn't ended: downloads an .ics file with the end date (#717)
- Scan a label, manual or warranty card: Claude reads brand, model, serial, purchase date and warranty term for the homeowner to check, and "Save as appliance" adds it as a fixture to a chosen room (or a new one), with the warranty end date worked out from purchase date + term
- Filter by status and service type
- Export to PDF

---

### Insurance Defense Mode (`/insurance-defense`)

- Filter jobs by insurance-relevant service (roof, HVAC, electrical, plumbing, etc.)
- Generate a filtered report of these jobs (sorted by system + date)
- Print / share for insurance claims
- Sensor × insurer discount estimator (IoT coverage → potential discount)
- Florida inspection readiness (Florida properties only; `services/insuranceReadiness.ts`, `components/InsuranceReadiness.tsx`): the 4-point systems (roof, electrical, plumbing incl. water heater, HVAC) and the wind-mitigation credits (building code, roof covering permit, opening protection, attic items), each marked "In your record", "Partly recorded", "Not recorded yet" or "Inspector checks", with the record lines behind it and what's missing. Uses jobs plus the property's system ages (editable there). Panel brand, wiring and pipe material aren't tracked, so those systems are never shown as fully documented. Prints with the report. "Get inspector quotes" opens `/quotes/new` pre-filled (service type Other). It never predicts insurability or premiums.
- The discount estimate is labelled as an AI estimate whose insurer and program names may be wrong

---

### Resale Ready (`/resale-ready`)

- Pre-sale preparation checklist
- Inspection report integration
- Repair recommendations (critical vs. nice-to-have)
- Timeline-to-sale-readiness score based on system ages, recent work, and inspections

---

### Sensors & IoT (`/sensors`)

- Register devices: Nest · Ecobee · Moen Flo · Ring Alarm · Honeywell Home · Rheem EcoNet · Sense · Emporia Vue · Rachio · SmartThings · Home Assistant · Manual
- Pending alerts panel: water leaks, temperature anomalies, filter replacements, etc.
- Auto-create pending jobs from Critical severity events
- Active / Inactive badge per device; deactivate device
- Stats bar: active devices, active alerts, auto-created jobs

---

### Recurring Services

**Create (`/recurring/new`)**
- Service type (HVAC, Pest, Landscaping, Pool, etc.)
- Contractor
- Frequency (monthly / quarterly / bi-annual / annual)
- Cost per visit
- Start / end date
- Each completed visit auto-logged as a job

**Manage (`/recurring/:id`)**
- Service details + visit history
- Edit frequency / cost
- Cancel contract

---

### Reports & Sharing

**Generate report** (modal on property detail)
- Expiry (days) + view limit + visibility level (Public / LinkOnly / Private)
- Optional: hide amounts, select rooms to include
- Produces a share token → `/report/:token`

**Public report (`/report/:token`)**
- Print-ready, no auth required
- Realtor co-branding if configured
- Visibility controlled by owner

**Badge (`/badge/:token`) and Certificate (`/cert/:token`)**
- Embeddable proof-of-score widgets

**Signed records (`/verify-record`)**
- The report canister signs each report link and score certificate when it's created (threshold Ed25519)
- Reports and certificates show "Signed by HomeGentic", checked in the viewer's browser, with **Download signed copy**
- Anyone can check a signed copy on `/verify-record` or with any Ed25519 tool; the page states what a signature does and doesn't prove

**HomeGentic Score** — one formula (`packages/shared/src/score.ts`, mirrored by `backend/shared/Score.mo`) for the dashboard, reports, certificates and the FSBO index:
- `(maintenance × 40 + modernization × 35 + verification × 25) / 100`
- Maintenance coverage: key systems with a job on record, each counted once from its best job (verified 100 %, DIY 80 %, other 50 %)
- System modernization: remaining rated life per major system, counted from the last major job (above a per-system cost floor) or the year built
- Verification depth: share of jobs verified
- The dashboard also applies decay for overdue maintenance; reports and certificates use the plain formula

**Insurance policy** (property page → Insurance tab, #711)
- The household's own copy of the declarations page: insurance company, policy number, renewal date, Coverage A and hurricane deductible (a percent of Coverage A, worked out in dollars, or a flat amount). Owners, co-owners and managers edit it; viewers read it
- Stored on the property canister (`setInsurancePolicy` / `getInsurancePolicy`, side map keyed by property id); dropped when the home is transferred or the owner deletes their data. Nothing is checked with or sent to the insurer
- Shows how many days to renewal, and flags a renewal date that has passed; the weekly Home Pulse email reminds in the 60 days before it
- "Add to calendar" next to the renewal date downloads it as an .ics file, without the policy number (#717)
- **Claim kit** (same tab): the household's own record of each claim: title, date of loss, cause, what happened, claim number, adjuster and contact, open/closed. A dated claim log (calls, visits, letters), damage photos stamped with their upload time (photo canister, jobId `claim_<claimId>`, described as "Insurance claim photo: <claim> (<file>)", counted toward plan photo limits; they stay with the home's photos after the claim record is deleted or the home is transferred, shown under "Photos from earlier claims", and are never used as the home's picture), and **Get repair quotes**, which opens the quote form with the home, a starting trade from the cause, and a description of the loss. Stored on the property canister (`createInsuranceClaim` / `updateInsuranceClaim` / `addInsuranceClaimLog` / `deleteInsuranceClaim` / `getInsuranceClaims`), up to 50 per home; dropped on transfer and deleteMyData. Policy and claims are in Download My Data. Nothing is filed with the insurer
- **Contents inventory** (same tab): the household's room-by-room list of what's in the home for a claim on belongings: item, room (from the Rooms tab, or none), category, quantity, value each, purchase date (from 1900), serial number, notes. Grouped by room with subtotals and a total, downloadable as CSV (formula cells neutralised). Photos and receipts (image or PDF) go to the photo canister under jobId `inventory_<itemId>`, described as "Inventory photo: …" or "Inventory receipt: …", count toward plan photo limits, are deleted with their item, and are never used as the home's picture. Stored on the property canister (`addInventoryItem` / `updateInventoryItem` / `deleteInventoryItem` / `getInventory`), up to 500 items per home; owner and managers edit, viewers read; dropped on transfer and deleteMyData; in Download My Data. HomeGentic doesn't appraise anything or send the list to an insurer

**House guide** (property page → House guide tab, #725)
- What a house-sitter, guest or cleaner needs: Wi-Fi network and password, alarm notes, trash and recycling days, where the water and gas shutoffs and electrical panel are, up to 10 contacts (with tap-to-call), notes, and up to 6 of the home's onboarding (baseline) photos. Stored exactly as typed, passwords and alarm codes included, and the tab says so. Owners, co-owners and managers edit; viewers read
- **Share links**: named, expiring links (1 to 90 days, at most 10 live per home) that anyone can open at `/guide/:token` without signing in. They show the guide and the home's street address and nothing else from the record; the page is `noindex`. Links can be turned off at once, and removing the guide ends them all; older expired or turned-off links are cleared as new ones are made, so a home keeps at most 30. Only people who can edit see the links
- Guide photos load through the link: on-chain bytes from the photo canister (`getGuidePhotoData`), off-chain bytes from the voice Worker (`GET /photos/<id>?guide=<token>`, checked with `guidePhotoAccess`). Both ask the property canister (`guideSharesPhoto`) whether that live link's guide lists that photo of that home; documents are never shown
- Stored on the property canister (`setHouseGuide` / `getHouseGuide` / `createHouseGuideLink` / `listHouseGuideLinks` / `revokeHouseGuideLink` / `getSharedHouseGuide`). The guide and its links are dropped when the home is transferred (the Wi-Fi and alarm are the seller's) and on deleteMyData; the guide is in Download My Data

**Move-in plan** (`/properties/:id/move-in`, #712)
- A checklist for a new owner's first weeks, written by the app from the home's own records (`services/moveInSteps.ts`): change the locks, find the shutoffs, test smoke and CO alarms, put the insurance on record, move the utilities, the homestead exemption, check appliances for recalls, change the HVAC filter, confirm system ages, and turn the purchase inspection into a repair list. Each step says what it's for and links to where it's done
- Two steps tick themselves when the record shows them: shutoffs (the house guide notes the water shutoff and electrical panel) and insurance (a policy is on file). The rest the household ticks
- Homestead: Florida homes get the Florida deadline (permanent home on January 1 of the year after the plan starts, file with the county property appraiser by March 1 of that year, Fla. Stat. 196.011) and a search link for the county appraiser; other states get no deadline, just a prompt to ask the county
- Recalls: uses the CPSC check of the appliances on record (as the dashboard does) and says when nothing matched, when it couldn't check, or when appliances still need adding
- **Inspection to tasks**: the owner uploads the inspection report from their purchase (a PDF up to 1.5 MB, or photos of the summary pages). The voice Worker (`POST /api/inspection-findings`, an AI route behind `aiGate` and the daily AI quota, `src/inspectionFindings.ts`) lists only what the inspector flagged, up to 25 items, each marked safety, repair or monitor. The owner reviews the list (labelled as read by AI, to check against the report), unticks what they don't want, and adds the rest as tasks; the report is also filed in the home's documents as an Inspection report unless they untick that. Repair and safety tasks have **Get quotes**, which opens the quote form with a trade from the area and a description
- The page says the steps are suggestions, not an inspection, and nothing on it says a home is safe or up to code
- A buyer who claims a home through a transfer gets a fresh plan (the seller's isn't passed on) and the claim page takes them to it; any owner can start one from the property page's **Move-in plan** button. While a plan has unfinished steps, the dashboard brief shows "Your move-in plan: N of M steps done" and opens it
- Stored on the property canister (`startMoveInPlan` / `getMoveInPlan` / `setMoveInStep` / `addMoveInTasks` / `deleteMoveInTask` / `endMoveInPlan`, side map keyed by property id): finished step ids and up to 60 tasks. Owners, co-owners and managers change it; viewers read it. Dropped on deleteMyData; in Download My Data

**Storm and emergency card** (`/properties/:id/emergency`, #715)
- One printable page per home, built in `packages/shared/src/emergency.ts` from what's already saved: the water and gas shutoffs and electrical panel (house guide text plus the onboarding photos of the shut-off and panel), alarm notes, the insurer and policy number, the claim line (a house guide contact whose role mentions insurance or claims) and the other guide contacts, with tap-to-call. It lists what's missing and links to the house guide and Insurance tab. Never shows the Wi-Fi details
- Opens from the property page's **Emergency card** button, and from the sensor page's critical-alert banner for leak and flood events ("Where's the water shut-off?")
- **Get emergency help** opens the quote form for the home with urgency set to Emergency
- Homes in hurricane states (Atlantic and Gulf coast states, Hawaii, the territories) also get a before-the-storm checklist (ticks kept in this browser, fresh each year), after-the-storm steps ending in the claim kit (photograph damage before cleanup, start a claim, call the claim line), and links to the National Hurricane Center, Ready.gov and, for Florida, the county emergency management list. Copy is practical steps only; the page leaves evacuation and safety calls to local emergency officials
- Mobile: the Property tab has an **Emergency card** row. The card is fetched whenever the Property tab loads and a copy is kept on the phone (per signed-in person, wiped on sign-out), so it opens without a network; the phone copy leaves out alarm notes and photos
- No canister changes: reads `getHouseGuide`, `getInsurancePolicy` and the `baseline_<propertyId>` photos

**Show me the problem** (`/properties/:id/problem`, from the emergency card)
- The owner describes what's wrong and can add a photo (JPEG, PNG, GIF or WebP, up to 4 MB). The voice Worker (`/api/problem-help`, `agents/voice/src/problemHelp.ts`, an AI route behind `aiGate` that counts against the daily AI limits) returns AI suggestions: likely causes, what's safe to try without tools or a licence, what to shut off, which trade to call, and an urgency. Danger signs (gas smell, smoke, sparks, water near electrical, CO alarm, someone hurt) put a "get out and call 911 or the utility" banner first and make the urgency Emergency
- Labelled as AI suggestions, not a diagnosis. The photo is only sent to the model to read and isn't saved
- One tap opens the quote form prefilled with the home, the suggested trade and urgency, and the owner's own words, all editable before sending

**Successor / legacy contact** (`/properties/:id/successor`, property page → Settings → Successor, #724)
- The owner names the person who can ask for the home's record if the owner dies or the home passes to a trust or heir (name, email, relationship) and gets a **successor link** (`/successor/<token>`) to give them or keep with their estate papers. HomeGentic doesn't email the successor; the email is for the reviewer. Saving again makes a new link and the old one stops working; neither renaming nor removing is allowed while a claim is open
- Rules (decided 2026-11-08): the person with the link signs in and sends a death certificate, letters of administration, letters testamentary or a trust document naming the trustee (PDF, JPEG or PNG up to 1.8 MB) with an optional note. One open claim per home; the owner can't open one. A HomeGentic admin reviews it (Admin → Successor Claims: open the document, approve, or reject with a reason the claimant reads). The record can move only once the claim is approved **and** 30 days have passed since it was opened; the claimant then presses **Take over the record** on `/successor-claims`, and it moves like a claimed transfer (the previous household loses access; the history entry is `succession:<claimId>`)
- The owner or any co-owner can cancel the claim at any point before it moves, from the successor page; the claimant can withdraw it. The proof document is held on the property canister only while the claim is open and deleted once it's approved-and-finished, rejected, cancelled or withdrawn
- Emails (notifications relay, `succession_claim_*` from the property canister's outbox): the owner and co-owners when a claim is opened, reminders on day 15 and day 27 while it's still open, and on approval; the claimant on approval, rejection or cancellation. These go out whatever the notification settings say, and the footer says so
- Copy: HomeGentic passes on the record only; it doesn't transfer the property or act in any estate or probate matter
- Stored on the property canister (`setSuccessor` / `getSuccessor` / `removeSuccessor` / `getSuccessionInvite` / `openSuccessionClaim` / `getOpenSuccessionClaim` / `getMySuccessionClaims` / `cancelSuccessionClaim` / `listSuccessionClaimsForReview` / `getSuccessionProof` / `reviewSuccessionClaim` / `completeSuccessionClaim` / `getSuccessionNotice` / `getNotificationEvents`, side maps). A sale (claimTransfer) drops the successor and cancels an open claim; deleteMyData drops the owner's successors and the claims on their homes, and the claims the caller sent; both are in Download My Data

**HOA and condo paperwork** (property page → HOA tab, #726)
- **Architectural review requests**: what was asked, details, status (not sent yet, waiting, approved, approved with conditions, denied, withdrawn), submitted and decision dates, conditions, the approval letter (a document from the vault) and the job for the work. A submitted request needs its date; a decision needs its date. Up to 100 per home
- **Special assessments**: title, amount, due date, paid date, notes and the notice (a vault document), with totals still owed and paid, past-due flags and Mark paid. Up to 100 per home
- **Condo association** (condo homes only): association name, last and next milestone inspection, last and next structural reserve study, their reports from the vault, notes; next dates within a year or past are flagged. The tab says HomeGentic records what the owner enters, doesn't check anything with the association, and doesn't say whether a building is safe
- Stored on the property canister (`addArchitecturalReview` / `updateArchitecturalReview` / `deleteArchitecturalReview` / `getArchitecturalReviews`, `addSpecialAssessment` / `updateSpecialAssessment` / `deleteSpecialAssessment` / `getSpecialAssessments`, `setCondoAssociationRecord` / `getCondoAssociationRecord`). Unlike the insurance records, these stay with the home when it's transferred (an approval runs with the property); deleteMyData drops them; in Download My Data

**Weekly Home Pulse email** (`agents/notifications/pulse.ts`)
- Mondays from 13:00 UTC, to homeowners who haven't turned it off (Settings → Notifications → Email: Weekly Home Pulse, on by default)
- Per property: HomeGentic Score, jobs waiting on the homeowner's signature, a home insurance renewal within 60 days (from the policy saved on the Insurance tab), systems past or near their rated life, warranties ending within 60 days, and the season's priorities for the climate zone with the last matching job
- One-click unsubscribe (RFC 8058); resumes where it stopped after a restart, never sends twice in a week

---

### FSBO Listing (Sell without an agent)

**Public listing page (`/for-sale/:propertyId`)**
- List price, property details, HomeGentic score badge
- Verified job summary (counts by service type)
- Photo gallery with full-screen lightbox
- Showing request form (name, contact, preferred time)

**Browse listings (`/homes`)**
- Filter by location, price range, property type, score range

**Listing manager (`/my-listing/:propertyId`) — authenticated owner**
- List price editor
- Photo gallery: add / remove / reorder (drag-and-drop)
- Listing status: Active / Under Contract / Sold
- Showing request inbox + response
- Offer inbox: accept / counter / reject
- Sealed-bid mode: encrypted offers, reveal after deadline
- Listing analytics: views, inquiries

---

### Agent-Assisted Sale (Listing Intent)

**"Thinking of selling?" prompts**
- Public page `/sell`: explains Bid to List, checks how many verified agents serve the visitor's city (`agent.countVerifiedAgentsForCities`), and sends them to sign up (or straight to `/listing/new` when signed in)
- Dashboard card: four weeks a year per home (each home's own weeks, from a hash of its id), only when at least 3 verified agents serve the home's city; "Not now" hides it until next year
- The same card also shows, under the same agent threshold, when the home's numbers rise: the HomeGentic score up 10+ points within 90 days of its weekly snapshots, or the state's FHFA house price index up 5%+ over the last four quarters (or since the loan, if newer) for a home with a mortgage card that has its original value and first payment date. The card says what moved. Falls never prompt. "Not now" remembers the score and estimate, so it returns only after another 10 points or 5%. Web dashboard only, kept in the browser like the score history (`@homegentic/shared/sellPrompt`: `scoreRise`, `indexValueRise`)
- Home Pulse: the same note once a year, in the home's prompt week, under the same agent threshold
- Copy never promises a commission level or a saving: agents set their own terms and the seller chooses

**Post listing intent (`/listing/new`)**
- Desired list price, target sale price, preferred commission range, notes
- Sends bid request to realtors in the marketplace

**Manage proposals (`/listing/:id`)**
- Side-by-side comparison of agent proposals: commission %, estimated net proceeds, timeline
- Accept proposal → agent selected
- Counter-proposal flow
- Post-acceptance milestones: Listed → Pending → Closed
- Offer log: all buyer offers received; accept / reject each
- Transaction close form: final sale price, closing date
- Agent performance logging

---

### Contractor Features

**Dashboard (`/contractor-dashboard`)**
- Leads list (filter by trade, urgency, location)
- Quote request detail + submit quote modal
- Active quotes (pending homeowner decision)
- Schedule visits: each won bid offers the homeowner visit times (see Quote Requests)
- Get paid in the app (Settings → Subscription): Stripe-hosted payout setup; a bank payment reaches the contractor once it clears (about 4 business days); on Contractor Free the 3% referral fee comes out of the payment instead of the saved card
- Completed jobs with homeowner reviews
- Earnings total ("Earnings via HG": accepted bid values) + trust score tracker
- ContractorPro: earnings view, accepted bids by month for the last 12 months (by the month the bid was sent), average accepted bid, CSV of every accepted bid

**Profile (`/contractor/profile`)**
- Specialties (multi-select)
- Name, email, phone, bio, license number, service area
- **Check with Florida DBPR** (every contractor, for a Florida-shaped licence number such as CGC1234567): the voice Worker (`POST /api/license/check`, once an hour per contractor) finds the number in DBPR's free weekly construction licensee file and records what it says on the contractor canister. The page shows the result in DBPR's terms: status, expiry, and whose name the licence is in. A number missing from the file is reported as "isn't in DBPR's file of current Florida construction licences", never as fake, because DBPR leaves lapsed licences out of the file. Changing the number hides the old result
- ContractorPro: **Portfolio**, pick up to 12 co-signed jobs (job credentials) and give each a title and write-up. Free contractors see what it is

**Public profile (`/contractor/:id`)**
- Specialties, trust score, jobs completed, license number, bio, reviews
- The DBPR result, with the check date and the date of DBPR's file (also on bid cards in `/quotes/:id`)
- ContractorPro: **Featured work** above the verified-work list (title, write-up, trade and co-signed month; never the address or homeowner), shown only while the contractor has ContractorPro
- Review form; a review-request link (`?review=<jobId>#review`) fills in the job ID
- Contact button (for authenticated homeowners)

**ContractorPro vs Contractor Free**
- New-lead alerts (push, email) go to ContractorPro as soon as the notification relay sees the lead and to everyone else 30 minutes later (`FREE_LEAD_DELAY_MS` in `agents/notifications/events.ts`; held alerts persist in the relay's data file and are dropped if the request closes first). The lead itself shows in every matching contractor's dashboard straight away
- When a job a ContractorPro contractor co-signed becomes verified, the homeowner gets a review-request email (the job canister's `review_request` outbox event; the relay checks the tier and uses the homeowner's Job Verified email setting)
- 50 photos per job instead of 5, 10 AI agent calls a day, no referral fee

**Referral fee (Contractor Free)**
- 3% of each bid a homeowner accepts, $20 minimum; ContractorPro pays none. The plan when the bid is sent decides
- A card must be saved before bidding: Settings, Subscription, "Save card with Stripe" (terms checkbox first; Stripe Checkout in setup mode via `POST /api/stripe/referral-card`). The quote canister refuses the bid otherwise, and the contractor dashboard shows a reminder
- Charged when the job is verified by both sides, or 60 days after acceptance if it never is (admins can waive). A job verified for the same home and trade within 180 days of a bid that was never accepted in the app is charged on that bid too
- The voice Worker's hourly cron charges due fees off-session to the saved card; a declined card gets a Stripe invoice (30 days), and a fee still unpaid 30 days after the decline pauses bidding
- Settings shows the card and every fee with its status; the admin dashboard's Referral Fees tab lists them all with a Waive button
- While a homeowner has an open request in a contractor's trade, that contractor's public profile holds back their phone and email (front end only) and points to the bids

**Directory (`/contractors`)**
- Filter by specialty; sort by trust score or job count
- Contractor cards with name, specialties, trust score, verification badge

**Out-of-network contractor sign-off (`/verify/:token`)**
- Public page — no HomeGentic account required
- Homeowner generates a single-use invite token from the job detail (via `InviteContractorModal`); shares it as a link or QR code
- Contractor opens the link, sees a read-only job preview (description, property address, date)
- Taps "Confirm & Sign" → `redeemInviteToken` co-signs the job record on-chain as the contractor party
- Token is consumed on redemption (single-use); job gains contractor signature, completing dual-signature verification

---

### Realtor / Agent Features (Bid to List)

Realtors compete for homeowners' listings in a sealed-bid auction. Identities stay masked until the winning agent's platform fee settles.

**Verify (`/agents/verify`)** — licence verification and card on file; required before any listing is visible.

**Browse (`/agents/browse`)** — masked opportunity feed. The open-slot count is the only cross-agent signal shown; never bid counts, bid contents or competitor identity.

**Bid (`/agents/listings/:id/bid`)** — submit sealed terms; the agent sees up front how the seller will see the bid.

**My bids (`/agents/bids`)** — status board. Agents are never told what others bid, how many bids a listing has, or why they lost.

**Award (`/agents/bids/:id`)** — fee receipt, seller identity and record access, available once the platform fee ($399 default) has settled.

---

### Settings (`/settings`)

- **Account tab** — edit email, phone; view role; realtor co-branding link
- **Subscription tab** — current plan + features; upgrade options; pause (1/2/3 months); cancel with confirmation
- **Notifications tab** — dashboard Home Pulse tips and score alerts (this browser), the weekly Home Pulse email, email/SMS preferences per event type (differs by role)
- **Privacy tab** — visibility controls (public report, contractor visibility, trust score); export data as JSON

---

### Admin Dashboard (`/admin`)

- **Verifications tab** — list properties pending admin review; approve / reject
- **Successor Claims tab** — successor claims waiting for review (#724): open the proof document, approve, or reject with a reason
- **Tiers tab** — subscription counts by tier; breakdown chart
- **Cycles tab** — ICP canister burn rate and runway (days remaining); critical warning if runway < 7 days
- **Referrals tab** — referral metrics and payout tracking

---

## Subscription Tier Gates

Homeowner pricing is a single paid plan — **Pro, $59/year**. Free is not
fully blocked: it gets real (if capped) access to core record-keeping —
registering a property, logging jobs, uploading photos, requesting
quotes, and using Bid to List — at the same limits the old retired Basic
tier offered, plus the AI/intelligence feature set (Market Intelligence,
Predictive Maintenance, Warranty Wallet, Recurring Services, Sensors,
People). Only Insurance Defense and Resale Ready stay Pro-only.

| Feature | Free | Pro ($59/yr) |
|---|---|---|
| Properties | 1 | 20 |
| Photos per job | 5 | 30 |
| Documents per home | 25 | 250 |
| Open quote requests | 3 | Unlimited |
| Job logging (DIY + contractor) | ✓ | ✓ |
| Bid to List access | ✓ | ✓ |
| AI agent calls | 10/week | 10/day |
| Score breakdown | – | ✓ |
| Warranty Wallet | ✓ | ✓ |
| Recurring Services | ✓ | ✓ |
| Market Intelligence | ✓ | ✓ |
| Predictive Maintenance | ✓ | ✓ |
| 5-Year Maintenance Calendar | ✓ | ✓ |
| Sensors | ✓ | ✓ |
| People | ✓ | ✓ |
| Insurance Defense Mode | – | ✓ |
| Resale Ready | – | ✓ |

Free's AI agent-call allowance resets weekly (Monday 00:00 UTC) rather
than daily like every other tier — see `TIER_PERIOD` in
`agents/voice/agentLimiter.ts` and `docs/AI_RATE_LIMITS.md` for the
cost rationale (Free carries $0 revenue to offset the cost, so its
allowance is both smaller and paced weekly).

Contractor tiers: **ContractorFree** (profile, leads and bids with a saved card, 3% referral fee per accepted bid, $20 minimum) · **ContractorPro** ($40/mo, quote submissions + earnings dashboard + reviews)

Realtors have no subscription tier: when a seller chooses an agent in a Bid to List auction, the agent's brokerage pays HomeGentic, Inc. (a licensed Florida brokerage) a one-time referral fee, broker to broker (`listing.getPlatformFee()`, $399 default). The broker signs the brokerage up, approves its agents and pays on `/brokerage`.

---

## Key Modals (wired from multiple locations)

| Modal | Triggered from |
|---|---|
| `LogJobModal` | Dashboard, property detail, property header |
| `GenerateReportModal` | Property detail, dashboard |
| `RequestQuoteModal` | Dashboard, property detail |
| `InviteContractorModal` | Property detail, job detail |
| `RegisterDeviceModal` | Sensors page |
| `PropertyVerifyModal` | Property detail settings tab |
| `SystemAgesModal` | Property detail, maintenance page |
| `RecurringServiceCreateModal` | Dashboard, property detail |
| `InitListingModal` | Dashboard, property detail |
| `AddRoomModal` | Property detail rooms tab |
| `UpgradeModal` | Various tier-gated surfaces |

---

## Voice Agent

Floating mic button on every authenticated page (mounted in `Layout`).

- Tap → speak a question → hear a spoken response
- Knows: authenticated user's properties + recent jobs (fetched live from ICP)
- Topics: maintenance schedules, upgrade ROI, contractor guidance, system lifespans, property value context
- Powered by Claude via the voice Worker (`agents/voice`)
- Rate-limited by tier (see AI_RATE_LIMITS.md)
- Max 5 tool-use turns per interaction

---

## Key Data Flows

### Job logged
Property selected → Job form submitted → Written to ICP `job` canister → Score recomputed → Activity feed updated → If sensor-triggered: alert acknowledged

### Quote accepted
Homeowner accepts bid → Quote marked accepted → Job created from quote → Contractor notified → Job appears in contractor dashboard → Contractor offers visit times (`quote.offerVisitTimes`) → Homeowner books one (`bookVisitTime`) → Both notified, reminder the day before → Job done → Homeowner pays in the app (bank at the accepted price, or card at the card price) → Contractor notified when the payment is on its way and when it has gone through

### Agent proposal accepted
Homeowner accepts proposal → Agent selected → Transaction milestones created (Listed → Pending → Closed) → Transaction close form → Final sale price logged → Agent performance recorded

### FSBO offer flow
Buyer submits offer at `/for-sale/:id` → Seller sees offer in `/my-listing/:id` → Seller accepts / counters / rejects → If sealed-bid: encrypted until reveal deadline

### Report shared
Owner generates report → Share token created with expiry + view limit → Token-based URL shared → Any visitor with link can view (no auth) → Realtor co-branding shown if configured

### Sensor event → job
IoT device reports Critical event → `sensor` canister auto-creates pending job → Alert appears on `/sensors` → Homeowner can review and approve or dismiss

### Verification
Homeowner uploads ownership doc → `property` canister stores hash → Admin reviews in admin dashboard → Verification level upgraded → Score badge updates
