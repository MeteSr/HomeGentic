# HomeGentic API Reference

All canisters return `Result.Result<T, Error>` on update calls unless noted otherwise.

**Errors.** Each canister's `Error` contains the shared cases from `backend/shared/Errors.mo` plus the cases listed in its section. A client can rely on these:

| Case | Meaning | Retry |
|---|---|---|
| `#NotAuthorized` | The caller may not do this (anonymous, not the owner, not an admin) | No |
| `#NotFound` | The thing asked for doesn't exist | No |
| `#InvalidInput : Text` | The request isn't acceptable, including a daily or per-property cap; the text is for a person | Not as sent |
| `#Paused` | An admin paused writes on this canister | Later |
| `#RateLimited` | The caller went over the per-minute update limit | After a minute |
| `#Unavailable : Text` | A canister this one depends on isn't wired or didn't answer; the text is for a person | Later |

**Read limits.** The access-checked reads that are update calls (`job.getJobsForProperty`, `bills.getBillsForProperty` / `getUsageTrend` / `getRecurringExpensesForProperty`, `recurring.getByProperty` / `getRecurringService` / `getVisitLogs`, `maintenance.getScheduleByProperty`) have their own per-caller limit, 120 a minute by default (`setReadRateLimit`, admin only; 0 turns it off). Over it, a `Result` read answers `#RateLimited` and a plain-list read returns an empty list. Admins and trusted canisters aren't counted. The batch composite queries are not limited.

Every canister exposes a metrics query — `getMetrics()` in most, `metrics()` in agent, audit, bills, fee, listing and referrals — and the admin lifecycle methods listed at the end of each section.

Signatures and query/update types in this file are generated from the Motoko source; the canister's `main.mo` is authoritative if they ever disagree.

**Admin bootstrap.** Except `auth` (whose deployer principal is an install argument), a fresh canister has no admin: `setBootstrapNonce(nonce)` must be called first, then `addAdmin(principal, nonce)` — or `initAdmins(principals, nonce)` on `payment`, `agent` and `fee`. The nonce is single-use. `scripts/deploy.sh` generates one and does this automatically.

---

## Auth Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `register` | update | `(args: RegisterArgs)` | Register a new user |
| `getProfile` | query | `()` | Get caller's profile |
| `updateProfile` | update | `(args: UpdateArgs)` | Update email / phone |
| `hasRole` | query | `(role: UserRole)` | Check caller's role |
| `recordLogin` | update | `()` | Record a login timestamp |
| `getUserStats` | query | `()` | Aggregate user stats (counts by tier/role) |
| `completeOnboarding` | update | `()` | Mark the caller's onboarding as complete so they are not redirected to the wizard on subsequent logins. |
| `issueAgentSession` | update | `()` | Issue a 24-hour voice-agent session token (`hgs_…`) for the caller. Earlier tokens keep working (one per device), up to 5 live; past that the oldest is dropped. Registered users only (`#NotFound` otherwise). |
| `issueServiceSession` | update | `(audience: ServiceAudience)` | Issue a 24-hour token for one off-chain service (`#notifications` = notification relay, `#iotGateway` = IoT gateway), keeping the caller's earlier tokens for that service (up to 5 live, oldest dropped first). Registered users only (`#NotFound` otherwise). Every other service, the voice Worker included, refuses it. |
| `revokeAgentSession` | update | `()` | Revoke all of the caller's tokens (voice Worker and every service), e.g. on sign-out. |
| `resolveAgentSession` | query | `(token: Text)` | Principal owning a live voice Worker token, or null. Called by the voice Worker; service tokens resolve to null. |
| `resolveServiceSession` | query | `(token: Text, audience: ServiceAudience)` | Principal owning a live token issued for `audience`, or null (also null for a token issued for another service or for the voice Worker). Called by the notification relay and IoT gateway. |
| `getNotificationContact` | query | `(p: Principal)` | Notifier/admin: `?{ email }` for an active user with an email on file, else null — read by the notification relay to send notification email |
| `getPulseRecipients` | query | `(after: ?Principal, limit: Nat)` | Notifier/admin: `{ principal; email }` for active homeowners with an email, in principal order after `after` (max 200 per page) — the weekly Home Pulse email's recipient list |
| `addNotifier` / `removeNotifier` | update | `(p: Principal)` | Admin: allow or revoke a principal (the relay's) calling `getNotificationContact` and `getPulseRecipients` |

**UserRole:** `#Homeowner | #Contractor | #Realtor | #Builder`

**Admin / Lifecycle:** `setUpdateRateLimit(n: Nat)` · `addAdmin(newAdmin: Principal)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `setAuditCanisterId(id: Principal)` · `getMetrics()`

---

## Property Canister

Owns property registration, ownership verification, transfers, and room/fixture CRUD (merged from old `room` canister).

### Property

| Method | Type | Signature | Description |
|---|---|---|---|
| `registerProperty` | update | `(args: RegisterPropertyArgs)` | Register a new property; an address the caller already owns returns that home unchanged |
| `getMyProperties` | query | `()` | Caller's properties |
| `getPropertiesByOwner` | query | `(owner: Principal)` | Properties for a given owner |
| `getProperty` | query | `(id: Text)` | Get property by ID |
| `getPropertyOwner` | query | `(id: Text)` | Get property owner principal |
| `getVerificationLevel` | query | `(id: Text)` | Get verification level string |
| `getPropertyLimitForTier` | query | `(tier: SubscriptionTier)` | Max properties allowed for tier |
| `getPendingVerifications` | update | `()` | Admin: list properties awaiting review |
| `submitVerification` | update | `(propertyId: Text, method: Text, documentHash: Text, nameOnDoc: ?Text)` | Homeowner submits for verification |
| `verifyProperty` | update | `(id: Text, level: VerificationLevel, method: ?Text)` | Admin: approve verification |
| `bulkRegisterProperties` | update | `(rows: [RegisterPropertyArgs])` | Admin: bulk seed |
| `isAdminPrincipal` | query | `(p: Principal)` | Check if principal is admin |
| `getPulseProperties` | query | `(owner: Principal)` | Notifier/admin: `{ id; address; city; state; zipCode; yearBuilt }` for the owner's active properties — the weekly Home Pulse email. No identity or verification evidence |
| `addNotifier` / `removeNotifier` | update | `(p: Principal)` | Admin: allow or revoke a principal (the notification relay's) calling `getPulseProperties` |

### Ownership Transfer

| Method | Type | Signature | Description |
|---|---|---|---|
| `initiateTransfer` | update | `(propertyId: Text)` | Seller generates a bearer token for handing the property to a buyer |
| `claimTransfer` | update | `(token: Text)` | Buyer claims the property with the transfer token. The claim stands at once; the calls it owes other canisters (what the seller keeps, whose access ends, the buyer's free Pro year for a Basic/Premium-verified home) are retried until each is delivered. |
| `getPendingTransferByToken` | query | `(token: Text)` | Looks up a pending transfer by its bearer token. |
| `cancelTransfer` | update | `(propertyId: Text)` | Cancel a pending transfer |
| `getPendingTransfer` | query | `(propertyId: Text)` | Get pending transfer record |
| `getOwnershipHistory` | query | `(propertyId: Text)` | Full transfer history, for the current owner, co-owners, admins and canisters (empty for anyone else) |

### Rooms & Fixtures

| Method | Type | Signature | Description |
|---|---|---|---|
| `createRoom` | update | `(args: CreateRoomArgs)` | Add a room to a property |
| `getRoom` | query | `(id: Text)` | Get room by ID |
| `getRoomsByProperty` | query | `(propertyId: Text)` | All rooms for a property |
| `updateRoom` | update | `(id: Text, args: UpdateRoomArgs)` | Update room metadata |
| `deleteRoom` | update | `(id: Text)` | Delete a room |
| `addFixture` | update | `(roomId: Text, args: AddFixtureArgs)` | Add a fixture to a room |
| `updateFixture` | update | `(roomId: Text, fixtureId: Text, args: AddFixtureArgs)` | Update a fixture |
| `removeFixture` | update | `(roomId: Text, fixtureId: Text)` | Remove a fixture |
| `getRoomMetrics` | query | `()` | Room/fixture counts |

### Managers & Approvals

| Method | Type | Signature | Description |
|---|---|---|---|
| `inviteManager` | update | `(propertyId: Text, role: ManagerRole, displayName: Text, spendLimitCents: ?Nat)` | Step 1: owner generates a bearer-token invite for a manager. |
| `getManagerInviteByToken` | query | `(token: Text)` | Look up a pending manager invite by token — used by the claim page to display context before the invitee logs in (unauthenticated query). |
| `claimManagerRole` | update | `(token: Text)` | Step 2: invitee claims manager access using the bearer token. |
| `cancelManagerInvite` | update | `(propertyId: Text, token: Text)` | Owner cancels a pending (not yet claimed) invite before it's accepted. |
| `updateManagerRole` | update | `(propertyId: Text, managerPrincipal: Principal, newRole: ManagerRole, newSpendLimitCents: ?Nat)` | Owner changes an existing manager's role and/or spend limit. |
| `removeManager` | update | `(propertyId: Text, managerPrincipal: Principal)` | Owner removes a manager from a property. They stop reading the home's jobs, including ones they logged. |
| `resignAsManager` | update | `(propertyId: Text)` | Manager voluntarily removes themselves. |
| `recordManagerActivity` | update | `(propertyId: Text, description: Text)` | Called by a Manager-role user (via the frontend) after completing a significant write action to notify the property owner. |
| `getAccessRole` | query | `(propertyId: Text, principal: Principal)` | The principal's role on a property, or null when the property doesn't exist. Answers a caller about themself, and admins and canisters about anyone; null otherwise. |
| `getAccessRoles` | query | `(propertyIds: [Text], principal: Principal)` | `getAccessRole` for up to 100 properties, in the same order; lets job, bills and recurring check every property in one call. Same callers as `getAccessRole`. |
| `isAuthorized` | query | `(propertyId: Text, caller: Principal, requireWrite: Bool)` | True if `caller` is the owner or an authorised manager. Answers a caller about themself, and admins and canisters about anyone; false otherwise. |
| `requestApproval` | update | `(propertyId: Text, description: Text, amountCents: Nat)` | Called by a Manager who wants to spend above their limit (or a Viewer requesting an action they can't take directly). |
| `respondToApproval` | update | `(propertyId: Text, approvalId: Nat, approve: Bool)` | Owner approves or declines a pending approval request. |
| `dismissNotifications` | update | `(propertyId: Text)` | Owner dismisses all notifications for a property (marks as seen + clears). |

### Other

| Method | Type | Signature | Description |
|---|---|---|---|
| `getPropertyYearBuilt` | query | `(id: Text)` | Returns the year a property was built, or null if not found. |
| `markIdentityCleared` | update | `(propertyId: Text, sessionId: Text, name: Text)` | Called by the backend webhook handler after Stripe Identity confirms verification. |

**Admin / Lifecycle:** `isAdminPrincipal(p: Principal)` · `setPaymentCanisterId(id: Principal)` · `setBillsCanisterId(id: Principal)` · `setReportCanisterId(id: Principal)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `setAuditCanisterId(id: Principal)` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Job Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `createJob` | update | `(propertyId: Text, title: Text, serviceType: ServiceType, description: Text, contractorName: ?Text, amount: Nat, completedDate: Time.Time, permitNumber: ?Text, warrantyMonths: ?Nat, isDiy: Bool, sourceQuoteId: ?Text)` | Create a maintenance job |
| `getJob` | query | `(jobId: Text)` | Get job by ID |
| `getJobsForProperty` | update | `(propertyId: Text)` | All jobs for a property |
| `getJobsForProperties` | composite query | `(propertyIds: [Text])` | Jobs for up to 100 properties in one call; properties the caller has no role on are skipped |
| `getJobsByOwner` | query | `(owner: Principal)` | All jobs for an owner (the owner, admins, trusted canisters and notifiers — the relay builds the weekly Home Pulse email from them) |
| `getJobsPendingMySignature` | query | `()` | Jobs awaiting caller's signature |
| `updateJobStatus` | update | `(jobId: Text, status: JobStatus)` | Update job status |
| `linkContractor` | update | `(jobId: Text, contractorPrincipal: Principal)` | Link a contractor to a job |
| `verifyJob` | update | `(jobId: Text)` | Sign job (homeowner or contractor) |
| `createInviteToken` | update | `(jobId: Text, propertyAddress: Text)` | Generate invite token for contractor |
| `getJobByInviteToken` | query | `(token: Text)` | Preview job via invite token; `#InvalidInput` once the link's 48 hours are over |
| `redeemInviteToken` | update | `(token: Text, contractorName: Text, phone: Text, email: Text, licenseNumber: ?Text)` | Contractor redeems token to link themselves |
| `getCertificationData` | query | `(propertyId: Text)` | Aggregated score + verified job count |
| `createSensorJob` | update | `(propertyId: Text, homeowner: Principal, title: Text, serviceType: ServiceType, description: Text)` | Trusted: auto-create job from IoT event |
| `builderImportJob` | update | `(propertyId: Text, serviceType: ServiceType, contractorName: Text, amount: Nat, completedDate: Time.Time, description: Text, permitNumber: ?Text, warrantyMonths: ?Nat)` | Admin only: import a builder's pre-verified job record |
| `createJobProposal` | update | `(propertyId: Text, title: Text, serviceType: ServiceType, description: Text, contractorName: ?Text, amount: Nat, completedDate: Time.Time, permitNumber: ?Text, warrantyMonths: ?Nat)` | Called by a contractor to propose a completed job for homeowner approval. |
| `approveJobProposal` | update | `(jobId: Text)` | Homeowner approves a pending contractor proposal. |
| `rejectJobProposal` | update | `(jobId: Text)` | Homeowner rejects a pending contractor proposal. |
| `getJobSnapshotsForProperty` | query | `(propertyId: Text)` | The score inputs for each of a property's jobs (`{ serviceType; completedYear; amountCents; isDiy; isVerified }`), read by the market canister's `computePropertyScore` (a trusted canister) and the weekly Home Pulse email (a notifier). Anyone else gets only the jobs they are the homeowner on. |
| `getReferralJobs` | update | `()` | Returns all jobs that were sourced via a HomeGentic quote request. |
| `getNotificationEvents` | query | `(afterSeq: Nat, limit: Nat)` | Notifier/admin: notification outbox events after `afterSeq` (max 200), with `latestSeq` — read by the notification relay. See `backend/shared/Notify.mo` |
| `addNotifier` / `removeNotifier` | update | `(p: Principal)` | Admin: allow or revoke a principal (the relay's) reading the outbox |
| `getMyInboxToken` | update | `()` → `Result<Text>` | The caller's invoice-forwarding token (created on first call); the address is `h-<token>@INBOX_DOMAIN` |
| `resetMyInboxToken` | update | `()` → `Result<Text>` | A new token; mail to the old address is dropped from then on |
| `relayAddEmailDraft` | update | `(token: Text, input: EmailDraftInput)` → `Result<Text>` | Inbox relay (the voice Worker) only: file a draft read from a forwarded invoice. `#NotFound` for an unknown token; `#InvalidInput` past 30 drafts a day or 50 open |
| `getMyEmailDrafts` | query | `()` → `[EmailDraft]` | The caller's drafts, newest first. A draft never becomes a job by itself |
| `dismissEmailDraft` | update | `(id: Text)` | Delete one of the caller's drafts (the app also does this after the homeowner logs it) |
| `addInboxRelay` / `removeInboxRelay` | update | `(p: Principal)` | Admin: allow or revoke the principal that files drafts |
| `setCostSharing` | update | `(propertyId: Text, share: Bool)` | Owner only: share (or stop sharing) a home's finished job costs in the anonymous local ranges. The ZIP is read from the home's record. Cleared on sale (`propertyTransferred`) and `deleteMyData` |
| `getMyCostSharing` | query | `()` → `[Text]` | The caller's homes that share their costs |
| `getVerifiedLocalCosts` | query | `(serviceType: Text, zip: Text)` → `?{ low; median; high; homes; area }` | Public. p25/median/p75 (cents, two significant figures) of each sharing home's newest job of that trade finished in the last 24 months, signed by the homeowner and a verified contractor, not DIY. ZIP first, else its first 3 digits (`area` "328xx"). Null under 5 homes or 3 contractors; `homes` rounded down to a multiple of 5 |
| `accessChanged` | update | `(propertyId: Text, who: Principal, allowed: Bool)` | `property` only: someone's access to the home ended (or began again), so they stop reading its jobs, including ones they logged |

**EmailDraft:** `{ id; owner; receivedAt: Int; fromAddress; subject; title; serviceType: Text (label, "" if unknown); contractorName; amountCents: Nat; completedDate: Text (YYYY-MM-DD or ""); warrantyMonths: Nat; description }`. `EmailDraftInput` is the same without `id`, `owner` and `receivedAt`. `deleteMyData` removes the caller's token and drafts.

**JobStatus:** `#Pending | #InProgress | #Completed | #Verified | #PendingHomeownerApproval | #RejectedByHomeowner`

**ServiceType** (shared by job, quote and contractor — `backend/shared/ServiceType.mo`): `#Roofing | #HVAC | #Plumbing | #Electrical | #Painting | #Flooring | #Windows | #Landscaping | #Gutters | #GeneralHandyman | #Pest | #Concrete | #Fencing | #Insulation | #Solar | #Pool | #Foundation | #Drywall | #KitchenRemodel | #BathroomRemodel | #Other`

**Admin / Lifecycle:** `setContractorCanisterId(id: Text)` · `setPropertyCanisterId(id: Text)` · `setPaymentCanisterId(id: Text)` · `addSensorCanister(sensor: Principal)` · `setUpdateRateLimit(n: Nat)` · `setReadRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Contractor Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `register` | update | `(args: RegisterArgs)` | Register as a contractor; initializes `serviceZips=[]` |
| `getMyProfile` | query | `()` | Caller's contractor profile |
| `getContractor` | query | `(c: Principal)` | Get contractor by principal. `email` and `notifyEmail` are blank unless the caller is the contractor, an admin, a trusted canister, the voice Worker (licence relay) or the notification relay (notifier); the same applies to `getAll`, `getPage`, `getByZip` and `getBySpecialty` |
| `getContractorEmail` | composite query | `(c: Principal)` | The contractor's email for a homeowner who has worked with them: a job with them (an approved proposal counts) or a bid from them on a request that's accepted, closed or cancelled. Asks `job.hasJobWithContractor` and `quote.hasBidFrom`, which answer only the contractor canister |
| `getAll` | query | `()` | List contractors in the directory (unlisted profiles are left out except for themselves, admins and trusted canisters; same for `getPage`, `getBySpecialty`, `getByZip`) |
| `getBySpecialty` | query | `(s: ServiceType)` | Filter listed contractors by specialty |
| `getByZip` | query | `(zipCode: Text)` | Listed contractors who explicitly list that zip code in `serviceZips` (at most 500, as `getAll`; same for `getBySpecialty`) |
| `getLeadAlertTargets` | query | `()` | The first 500 contractors' lead-matching fields, listed or not, without name or contact details. Notification relay and admins only (empty for anyone else); kept for older relay builds |
| `getLeadAlertTargetsPage` | query | `(after: ?Principal, limit: Nat)` | The same fields a page at a time (at most 200, in principal order). Notification relay and admins only |
| `setProfilePrivacy` | update | `(p: ProfilePrivacy)` | Settings → Privacy; `ProfilePrivacy = { listed: Bool, showTrustScore: Bool, showJobsCompleted: Bool }` (caller needs a profile) |
| `getMyProfilePrivacy` | query | `()` | Caller's privacy settings (defaults: all true) |
| `getProfilePrivacies` | query | `(ps: [Principal])` | Privacy settings for up to 500 contractors, in order; the public profile and directory card use them to hide the trust score and job count |
| `updateProfile` | update | `(args: UpdateArgs)` | Update contractor profile; `UpdateArgs` includes `serviceZips: [Text]` (max 50, each exactly 5 digits) |
| `submitReview` | update | `(contractorPrincipal: Principal, rating: Nat, comment: Text, jobId: Text)` | Submit a review (rate-limited: 10/day/user) |
| `getReviewsForContractor` | query | `(c: Principal)` | All reviews for a contractor |
| `recordJobVerified` | update | `(contractorPrincipal: Principal, jobId: Text, serviceType: Text, homeownerPrincipal: Principal)` | Trusted: increment verified job count |
| `getCredentials` | query | `(contractorPrincipal: Principal)` | Verified job credentials for a contractor |
| `updateNotificationPrefs` | update | `(args: NotificationPrefsArgs)` | Update job-match notification settings; `NotificationPrefsArgs = { notifyEmail: ?Text, notifyPush: ?Bool, alertZips: [Text] }` |
| `verifyContractor` | update | `(c: Principal)` | Admin: mark contractor as verified |
| `createOrLinkGuestProfile` | update | `(contractorPrincipal: Principal, name: Text, phone: Text, email: Text, licenseNumber: ?Text, serviceTypeText: Text, originJobId: Text)` | #518 — Called by the Job canister (cross-canister) when a guest (no-account) contractor redeems an invite token. |
| `getContractorStats` | query | `(p: Principal)` | Lightweight stats query used by the quote canister to check visibility thresholds. |
| `getPage` | query | `(from: Nat, limit: Nat)` | Paginated contractor list |
| `relayRecordLicenseCheck` | update | `(contractor: Principal, input: LicenseCheckInput)` | Licence relay (the voice Worker) or admin: record what Florida DBPR's licensee file says about the contractor's licence number. Refused when `input.licenseNumber` isn't the profile's current number (compared uppercased, without spaces or dashes). A check that matches DBPR's file claims the number for this account; `#AlreadyExists` when another account already holds it |
| `setLicenseHolder` | update | `(licenseNumber: Text, holder: ?Principal)` | Admin: move a licence number's hold to `holder`, or clear it (null), after support confirms who holds the licence. Only the holder's matching DBPR check is shown |
| `getLicenseCheck` | query | `(contractor: Principal)` | Public: the last DBPR lookup (`LicenseCheck`: number, found, licensee and DBA name, licence type, status, active, expiry, nameMatches, DBPR file date, checkedAt), or null when never checked or the number has changed since |
| `addLicenseRelay` / `removeLicenseRelay` | update | `(p: Principal)` | Admin: allow or revoke a principal recording licence checks |
| `addNotifier` / `removeNotifier` | update | `(p: Principal)` | Admin: allow or revoke the notification relay reading contractors' emails |
| `setQuoteCanisterId` | update | `(id: Text)` | Admin: wire the quote canister for `getContractorEmail` |
| `setPortfolio` | update | `(entries: [PortfolioInput])` | ContractorPro only (tier read live from `payment`; refused when payment isn't wired): replace the caller's featured jobs. `PortfolioInput = { credentialId: Nat, title: Text (1–80), description: Text (≤600) }`; each credential must be the caller's own, at most 12, no repeats. Returns `[PortfolioItem]` |
| `getPortfolio` | query | `(contractor: Principal)` | Public: featured jobs in order, each with the credential's `serviceType` and `verifiedAt`. The public page shows them only while `payment.getTierForPrincipal` says ContractorPro |

**ContractorProfile new fields (after #279):** `notifyEmail: ?Text` (override email for alerts; null = use profile email), `notifyPush: ?Bool` (opt-in to new-lead push alerts on the contractor's phones and browsers), `alertZips: [Text]` (subset of serviceZips to receive alerts for; empty = all serviceZips).

**Admin / Lifecycle:** `setJobCanisterId(id: Text)` · `setPaymentCanisterId(id: Principal)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Quote Canister

### Standard Quotes

| Method | Type | Signature | Description |
|---|---|---|---|
| `createQuoteRequest` | update | `(propertyId: Text, serviceType: ServiceType, description: Text, urgency: UrgencyLevel, zipCode: ?Text, minTrustScore: ?Nat, minJobsCompleted: ?Nat, minReviews: ?Nat, maxBids: ?Nat)` | Create a quote request; `zipCode` restricts visibility to contractors serving that zip |
| `getQuoteRequest` | query | `(requestId: Text)` | Get a request by ID |
| `getOpenRequests` | query | `()` | All open requests unfiltered (contractor view; fast query) |
| `getOpenRequestsForMe` | update | `()` | Open requests filtered to caller's `serviceZips`; contractors with empty `serviceZips` receive all requests; requests with no `zipCode` are always included |
| `getMyQuoteRequests` | query | `()` | Caller's requests |
| `submitQuote` | update | `(requestId: Text, amount: Nat, timeline: Nat, validUntil: Time.Time)` | Contractor submits a bid |
| `getQuotesForRequest` | query | `(requestId: Text)` | All bids on a request |
| `getLocalPriceStats` | query | `(serviceType: Text, zip: Text)` | Retired: always null. Local prices come from `job.getVerifiedLocalCosts` |
| `acceptQuote` | update | `(quoteId: Text)` | Homeowner accepts a bid |
| `closeQuoteRequest` | update | `(requestId: Text)` | Close a request without accepting |
| `getNotificationEvents` | query | `(afterSeq: Nat, limit: Nat)` | Notifier/admin: notification outbox events after `afterSeq` (max 200), with `latestSeq` — read by the notification relay. See `backend/shared/Notify.mo` |
| `addNotifier` / `removeNotifier` | update | `(p: Principal)` | Admin: allow or revoke a principal (the relay's) reading the outbox |

### Sealed Bids

| Method | Type | Signature | Description |
|---|---|---|---|
| `createSealedBidRequest` | update | `(propertyId: Text, serviceType: ServiceType, description: Text, urgency: UrgencyLevel, closeAtNs: Time.Time, zipCode: ?Text, minTrustScore: ?Nat, minJobsCompleted: ?Nat, minReviews: ?Nat, maxBids: ?Nat)` | Create a sealed-bid request; `closeAtNs` must be at least an hour away |
| `submitSealedBid` | update | `(requestId: Text, ciphertext: [Nat8], timelineDays: Nat)` | Contractor submits encrypted bid |
| `getMyBid` | query | `(requestId: Text)` | Caller's sealed bid |
| `revealBids` | update | `(requestId: Text)` | Reveal all bids after close |
| `getRevealedBids` | query | `(requestId: Text)` | All revealed bids |

**UrgencyLevel:** `#Low | #Medium | #High | #Emergency`

### Visit times on an accepted quote

Stored in a side map keyed by quote id. Each call notifies the other side through the outbox (`visit_*` kinds in `backend/shared/Notify.mo`); the relay adds a reminder the day before a booked visit.

| Method | Type | Signature | Description |
|---|---|---|---|
| `offerVisitTimes` | update | `(quoteId: Text, slots: [VisitSlot], note: Text)` | The accepted quote's contractor offers 1 to 5 times (future, at most 12 hours each, within 180 days) and a note of up to 300 characters. Replaces any earlier offer or booked time |
| `bookVisitTime` | update | `(quoteId: Text, slotIndex: Nat)` | The homeowner (or a manager with write access) books one offered time |
| `askForNewVisitTimes` | update | `(quoteId: Text)` | The homeowner releases any booked time and asks for others |
| `cancelVisit` | update | `(quoteId: Text)` | The contractor or the homeowner cancels |
| `getVisitBookings` | query | `(quoteIds: [Text])` | Bookings on up to 100 quotes the caller is the contractor or homeowner of (admins and the relay see all) |

**VisitSlot:** `{ startsAt: Int; endsAt: Int }` (nanoseconds). **VisitBooking:** `{ quoteId; requestId; status: #TimesOffered | #Booked | #NewTimesRequested | #Cancelled; offered: [VisitSlot]; booked: ?VisitSlot; note; updatedAt }`

### Paying a contractor in the app

Stripe Connect destination charges, run by the voice Worker (`agents/voice/src/jobPayments.ts`); the quote canister keeps the record and the rules in side maps (`payoutAccounts`, `jobPayments`). The homeowner pays once, by bank (ACH, the accepted price) or card (`cardPriceFor(bid)`, the bid grossed up for 2.9% + 30¢). HomeGentic keeps the 3% referral fee of a Contractor Free bid (held in the fee canister while the payment runs, so the hourly card charge skips it) plus the card fee on a card payment; Stripe moves the rest to the contractor once the charge succeeds, which for a bank payment is when it clears (about 4 business days). Payment events notify through the outbox (`job_payment_*` kinds in `backend/shared/Notify.mo`).

| Method | Type | Signature | Description |
|---|---|---|---|
| `cardPriceFor` | query | `(bidCents: Nat) -> Nat` | The card price for a bid |
| `getMyPayoutAccount` | query | `() -> ?PayoutAccount` | The calling contractor's Stripe account flags |
| `getPayoutReady` | query | `([Principal]) -> [(Principal, Bool)]` | Whether each of up to 100 contractors can be paid in the app |
| `getJobPayments` | query | `(quoteIds: [Text]) -> [JobPayment]` | Payments on quotes the caller is the homeowner or contractor of (the relay and notifiers see all) |
| `addPaymentRelay` / `removePaymentRelay` | update | `(Principal)` | Admin: the voice Worker's identity |
| `relaySetPayoutAccount` | update | `(Principal, PayoutAccount)` | Relay: record a contractor's Stripe account (onboarding, `account.updated`) |
| `relayGetPayoutAccount` | query | `(Principal) -> ?PayoutAccount` | Relay only: a contractor's account id (null for anyone else) |
| `relayPrepareJobPayment` | update | `(quoteId: Text, payer: Principal) -> PaymentTerms` | Relay: checks the payer is the homeowner of an accepted quote that isn't paid or in progress, the contractor can be paid, and holds the referral fee. Returns the prices |
| `relayRecordJobPayment` | update | `(quoteId, payer, method, referralFeeCents, checkoutRef)` | Relay: record the started Checkout session |
| `relayUpdateJobPayment` | update | `(quoteId, checkoutRef, status, paymentRef) -> { payment; refundCents }` | Relay: move the payment to Processing, Paid or Failed (idempotent; a stale session changes nothing). Paid settles the referral fee; if it had already been paid another way, `refundCents` is the part of HomeGentic's fee the Worker refunds. Failed releases the hold |

**JobPayment:** `{ quoteId; requestId; contractor; homeowner; method: #Bank | #Card; bidCents; amountCents; platformFeeCents; referralFeeCents; status: #Started | #Processing | #Paid | #Failed; checkoutRef; paymentRef; createdAt; updatedAt }`

Fee canister methods the quote canister calls (quote canister or admin only): `holdReferralFeeInApp(quoteId) -> ?Nat`, `settleReferralFeeInApp(quoteId, paymentRef) -> Bool` (false when the fee was already settled another way) and `releaseReferralFeeInApp(quoteId)`. A hold lasts 14 days.

### Request management & usage sharing

| Method | Type | Signature | Description |
|---|---|---|---|
| `cancelQuoteRequest` | update | `(requestId: Text)` | Cancel an open or quoted request. |
| `getOpenRequestsPage` | query | `(from: Nat, limit: Nat)` | Paginated open requests |
| `attachUsageSummary` | update | `(requestId: Text, summary: UsageSummary)` | Attach (or replace) utility usage on the caller's own open request. |
| `getUsageSummary` | update | `(requestId: Text)` | Usage attached to a request. |
| `removeUsageSummary` | update | `(requestId: Text)` | Stop sharing usage on the caller's request. |

### Sealed bids (vetKD)

| Method | Type | Signature | Description |
|---|---|---|---|
| `getIbePublicKey` | update | `()` | Returns the canister's BLS12-381 IBE public key for the sealed-bid context. |
| `revealBidsEncrypted` | update | `(requestId: Text, transportPublicKey: Blob)` | Derive the homeowner's IBE private key (encrypted to their transport public key) and return it together with all sealed bids for a request. A request with no bids returns an empty list and an empty key, with no derive. 5 per request and 10 per homeowner a day, 100 a day canister-wide, refused when cycles are low. |

**Admin / Lifecycle:** `setVetkdKeyName(name: Text)` · `getVetkdKeyName()` · `setPaymentCanisterId(id: Principal)` · `setContractorCanisterId(id: Principal)` · `setPropertyCanisterId(id: Principal)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Payment Canister

Owns subscription management and pricing table (merged from old `price` canister).

| Method | Type | Signature | Description |
|---|---|---|---|
| `subscribe` | update | `(tier: Tier)` | Subscribe to a tier |
| `getMySubscription` | query | `()` | Caller's active subscription |
| `getMyFreePlan` | query | `()` | Why the caller's running plan is free: `#Trial`, `#Grant` or `#Handoff`; null when paid for |
| `getSubscriptionStats` | query | `()` | Platform-wide subscription counts. `activePaid` and `estimatedMrrUsd` count only running plans someone paid for; `trialing` and `granted` count the free ones |
| `stripeActivateTrial` | update | `(user: Principal, tier: Tier, trialEndsAt: Int, stripeRef: Text)` | Stripe relay: a subscription in its free trial; the plan runs to the trial end and is recorded as a trial |
| `getTierForPrincipal` | query | `(p: Principal)` | Look up tier for any principal |
| `getPricing` | query | `(tier: Tier)` | Pricing info for a specific tier |
| `getAllPricing` | query | `()` | Pricing info for all tiers |

**Tier:** `#Free | #Pro | #ContractorFree | #ContractorPro`

`#Pro` ($59/year) is the only purchasable homeowner tier. A principal with
no subscription record is `#Free`. Other canisters read tiers from here via
`getTierForPrincipal`; admins set one with `grantSubscription`.

### Checkout, gifts & agent credits

| Method | Type | Signature | Description |
|---|---|---|---|
| `createStripeCheckoutSession` | update | `(tier: Tier, billing: BillingPeriod, gift: ?GiftMeta)` | Create a Stripe Checkout Session for a subscription upgrade. |
| `verifyStripeSession` | update | `(sessionId: Text)` | Verify a completed Stripe Checkout Session and activate the subscription. |
| `getPriceQuote` | update | `(tier: Tier)` | Returns the subscription price in e8s with a 5% buffer. |
| `cancelSubscription` | update | `()` | Mark the caller's subscription as cancelled-at-end-of-period. |
| `redeemGift` | update | `(giftToken: Text)` | Redeem a pending gift. |
| `grantHandoffYear` | update | `(buyer: Principal, propertyId: Text)` | Trusted canister (property) or admin: a year of Pro for the buyer who claimed a verified home's record. Once per buyer, once a year per property, never over a running paid plan. |
| `getMyHandoffGrant` | query | `()` | When the caller got a handoff Pro year (ns), if ever. |
| `adminActivateStripeSubscription` | update | `(userPrincipal: Principal, tier: Tier, months: Nat)` | Called by the voice Worker after Stripe confirms payment. |
| `adminGrantAgentCredits` | update | `(user: Principal, amount: Nat)` | Admin: grant agent credits to a principal after a verified Stripe payment. |
| `consumeAgentCredit` | update | `(user: Principal)` | Admin: atomically decrement 1 agent credit for a user. |
| `stripeRevokeAgentCredits` | update | `(user: Principal, amount: Nat, stripeRef: Text)` | Stripe relay or admin: a credit pack was refunded or charged back. Takes it off the balance once per reference, never below zero; returns what is left. The pack can't be granted afterwards |
| `stripeVoidGift` | update | `(giftToken: Text)` | Stripe relay or admin: a gift's payment was refunded or charged back. `true` once the unredeemed gift no longer works; `false` when it was already redeemed (left alone) |
| `configureStripe` | update | `(config: StripeConfig)` | Admin: set Stripe secret key and price IDs |

**Admin / Lifecycle:** `transform(args: OutCall.TransformationInput)` · `setUpdateRateLimit(n: Nat)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `setBootstrapNonce(nonce: Text)` · `initAdmins(newAdmins: [Principal], nonce: Text)` · `addAdmin(newAdmin: Principal)` · `removeAdmin(target: Principal)` · `isAdminPrincipal(p: Principal)` · `setAuditCanisterId(id: Principal)` · `getMetrics()`

---

## Photo Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `uploadPhoto` | update | `(jobId: Text, propertyId: Text, phase: ConstructionPhase, description: Text, hash: Text, data: [Nat8])` | Upload photo bytes; SHA-256 deduplication enforced |
| `getPhoto` | update | `(photoId: Text)` | Get photo metadata |
| `getPhotoData` | update | `(photoId: Text)` | Get raw photo bytes |
| `getPhotosByJob` | update | `(jobId: Text)` | Photos for a job |
| `getPhotosByRoom` | update | `(roomId: Text)` | Photos for a room |
| `getPhotosByProperty` | update | `(propertyId: Text)` | Photos for a property |
| `getPhotosByPhase` | update | `(jobId: Text, phase: ConstructionPhase)` | Photos filtered by construction phase |
| `verifyPhoto` | update | `(photoId: Text)` | Admin: mark photo as verified |
| `deletePhoto` | update | `(photoId: Text)` | Delete a photo (owner or admin) |
| `getPublicListingPhotos` | query | `(propertyId: Text)` | All photos for a FSBO listing — publicly readable without authentication. |
| `propertyTransferred` | update | `(propertyId: Text, at: ?Int)` | `property` only: a home was sold. Personal papers uploaded up to `at` stay private to their uploader |

**Admin / Lifecycle:** `setPaymentCanisterId(id: Principal)` · `setPropertyCanisterId(id: Principal)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `setAuditCanisterId(id: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Report Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `generateReport` | update | `(propertyId: Text, property: PropertyInput, jobs: [JobInput], recurringServices: [RecurringServiceInput], expiryDays: ?Nat, visibility: VisibilityLevel, rooms: ?[RoomInput], hideAmounts: ?Bool, hideContractors: ?Bool, hidePermits: ?Bool, hideDescriptions: ?Bool, billsSummary: ?BillsSummary)` | Generate an immutable report snapshot and share link |
| `getReport` | update | `(token: Text)` | Fetch report by share token (checks visibility + expiry); a Public link of an owner with public reports off is treated as BuyerOnly |
| `setAllowPublicReports` | update | `(allow: Bool)` | Settings → Privacy. While false, every Public link the caller created needs a signed-in viewer (also in `getBillsSummary` and `hasActivePublicShareLink`) |
| `getAllowPublicReports` | query | `()` | Caller's setting (default true) |
| `listShareLinks` | update | `(propertyId: Text)` | List all share links for a property |
| `getMyReports` | query | `(propertyIds: [Text])` | The caller's newest report snapshot for each of up to 100 properties; doesn't count as a view |
| `revokeShareLink` | update | `(token: Text)` | Revoke a share link |
| `issueCert` | update | `(propertyId: Text, payload: Text)` | Admin: issue an on-chain certificate |
| `verifyCert` | query | `(certId: Text)` | Verify a certificate by ID |
| `generateRiskProfile` | update | `(propertyId: Text, expiryDays: ?Nat, verificationLevel: Text)` | Generate a time-limited risk profile token. |
| `getRiskProfile` | query | `(token: Text)` | Retrieve a previously generated risk profile by token. |
| `getBillsSummary` | query | `(token: Text)` | The cost summary attached to a report, if the owner included one. |
| `hasActivePublicShareLink` | query | `(propertyId: Text)` | Returns true if the property has at least one active, non-expired share link with Public visibility. |
| `getReportAttestation` | query | `(token: Text)` | `?Attestation`: the signed statement behind a share link (same visibility and expiry checks as `getReport`), or null when the report predates signing |
| `getReportScore` | query | `(token: Text)` | `?Nat`: the HomeGentic Score the market canister computed when the report was generated |
| `getCertAttestation` | query | `(certId: Text)` | `?Attestation` for a score certificate |
| `getAttestationKey` | query | `()` | `?{ keyName; publicKey }`: the Ed25519 key reports are signed with now (shown on `/verify-record`) |
| `refreshAttestationKey` | update | `()` | Admin: fetch and cache the signing public key (`scripts/deploy.sh` runs it) |
| `setAttestationKeyName` | update | `(name: Text)` | Admin: `key_1` (mainnet), `test_key_1` (default) or `dfx_test_key` |
| `propertyTransferred` | update | `(propertyId: Text, at: Int)` | `property` only: a home changed hands. Ends share links and risk profiles made up to `at` |

**Signed records.** `generateReport` and `issueCert` sign a JSON statement of exactly what the link or certificate shows (fields the owner hid are left out) with threshold Ed25519 (`sign_with_schnorr`, derivation path `hg-attest-v1`). **Attestation:** `{ message: Text; signature: Blob; publicKey: Blob; keyName: Text; signedAt: Int }`. Signing costs about 26B cycles per record on `key_1`; it's skipped (the record is still created, unsigned) when the canister holds less than twice that. Check a downloaded copy at `/verify-record`, or with any Ed25519 library over `message`'s UTF-8 bytes.

**VisibilityLevel:** `#Public | #BuyerOnly`

**Admin / Lifecycle:** `setPropertyCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `setAuditCanisterId(id: Principal)` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `pause(durationSeconds: ?Nat)` · `unpause()` · `setSensorCanisterId(id: Text)` · `setRiskJobCanisterId(id: Text)` · `getMetrics()`

---

## Market Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `analyzeCompetitivePosition` | query | `(subject: PropertyJobSummary, comparisons: [PropertyJobSummary])` | ROI-ranked project analysis for a property |
| `recommendValueAddingProjects` | query | `(profile: PropertyProfile, currentJobs: [JobSummary], budget: Nat)` | Top recommended projects (2024 Remodeling Magazine data) |
| `recordMarketSnapshot` | update | `(zipCode: Text, medianSaleCents: Nat, medianDaysOnMarket: Nat, pricePerSqFtCents: Nat, trend: { #Rising; #Stable; #Declining })` | Admin: push a zip-level market snapshot |
| `getMarketSnapshot` | query | `(zipCode: Text)` | Get latest snapshot for a zip code |

### Score (vetKD-encrypted)

| Method | Type | Signature | Description |
|---|---|---|---|
| `computePropertyScore` | update | `(propertyId: Text)` | Compute the composite HomeGentic score (0-100) for a property by fetching its job history and yearBuilt cross-canister, then applying the same maintenance/moder |
| `submitScore` | update | `(propertyId: Text)` | Scores one of the caller's homes from the property and job canisters' own records (year built, zip, jobs). Needs edit access to the home and at least one job. |
| `getMyScoreEncrypted` | update | `(transportPublicKey: Blob)` | Returns the caller's stored score encrypted to their transport public key via vetKeys key derivation. Only for a caller whose last `submitScore` was for a verified (Basic or Premium) home. 3 per caller a day, 50 a day canister-wide, refused when cycles are low. |
| `getNeighborhoodPublicKey` | update | `()` | Returns the canister's vetKeys public key for the neighbourhood score context. |
| `getZipStats` | query | `(zipCode: Text)` | Public zip-level aggregate statistics. |

**Admin / Lifecycle:** `setVetkdKeyName(name: Text)` · `getVetkdKeyName()` · `setPropertyCanisterId(id: Text)` · `setJobCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Maintenance Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `predictMaintenance` | query | `(yearBuilt: Nat, jobs: [JobInput])` | Predict upcoming maintenance tasks for a property |
| `createScheduleEntry` | update | `(propertyId: Text, systemName: Text, taskDescription: Text, plannedYear: Nat, plannedMonth: ?Nat, estimatedCostCents: ?Nat)` | Create a maintenance schedule entry |
| `getScheduleByProperty` | update | `(propertyId: Text)` | All schedule entries for a property (live access check with `property`) |
| `getScheduleForProperties` | composite query | `(propertyIds: [Text])` | Schedule entries on up to 100 properties in one call; same access rule as `getScheduleByProperty` |
| `markCompleted` | update | `(entryId: Text)` | Mark a schedule entry as completed |

**Admin / Lifecycle:** `setPropertyCanisterId(id: Principal)` · `setUpdateRateLimit(n: Nat)` · `setReadRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Sensor Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `registerDevice` | update | `(propertyId: Text, externalDeviceId: Text, source: DeviceSource, name: Text)` | Register an IoT device for a property |
| `deactivateDevice` | update | `(deviceId: Text)` | Deactivate a device |
| `getDevicesForProperty` | query | `(propertyId: Text)` | All devices for a property |
| `recordEvent` | update | `(externalDeviceId: Text, eventType: SensorEventType, value: Float, unit: Text, rawPayload: Text)` | Gateway: record a sensor event; auto-creates pending job on Critical severity |
| `getEventsForProperty` | update | `(propertyId: Text, limit: Nat)` | Recent events for a property |
| `getPendingAlerts` | update | `(propertyId: Text)` | Unacknowledged critical events |

**Admin / Lifecycle:** `setJobCanisterId(id: Text)` · `setPropertyCanisterId(id: Text)` · `addGateway(gw: Principal)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Monitoring Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `recordCanisterMetrics` | update | `(canisterId: Principal, cyclesBalance: Nat, cyclesBurned: Nat, memoryBytes: Nat, memoryCapacity: Nat, requestCount: Nat, errorCount: Nat, avgResponseTimeMs: Nat)` | Push metrics for a canister |
| `recordCallCycles` | update | `(method: Text, cycles: Nat)` | Record cycles consumed by a call |
| `getAllCanisterMetrics` | query | `()` | Metrics for all tracked canisters |
| `calculateCostMetrics` | query | `(userCount: Nat)` | Cost breakdown (storage / compute / network) |
| `calculateProfitability` | query | `(revenue: Float, users: Nat, _activeUsers: Nat)` | ARPU, LTV, CAC, margin |
| `getActiveAlerts` | query | `()` | All unresolved alerts |
| `resolveAlert` | update | `(alertId: Text)` | Mark an alert as resolved |
| `createInfoAlert` | update | `(category: AlertCategory, canisterId: ?Principal, message: Text)` | Admin: fire a manual info-level alert |
| `generateDailyReport` | query | `(bm: BusinessMetrics)` | Render a formatted daily report string |
| `checkCycleLevels` | update | `()` | Query cycle balances for all registered canisters via the IC management canister. |
| `getCriticalCycleAlerts` | query | `()` | Return all unresolved Critical and Warning cycle alerts. |
| `getProductMetrics` | update | `()` | Pull live product metrics from property, job, quote, and payment canisters. |
| `recordFrontendError` | update | `(input: ErrorSummaryInput)` | Record or merge a frontend error summary from the voice server. |
| `resolveFrontendError` | update | `(fingerprint: Text)` | Admin: mark a recorded frontend error resolved |
| `registerCanister` | update | `(id: Principal, name: Text)` | Register a canister for cycle-level polling via checkCycleLevels(). |
| `unregisterCanister` | update | `(id: Principal)` | Remove a canister from the polling registry. |
| `getTrackedCanisters` | query | `()` | Return the current registry of tracked canisters. |

**AlertCategory:** `#Cycles | #ErrorRate | #ResponseTime | #Memory | #Milestone | #TopUp | #Stale`

**Admin / Lifecycle:** `setLowCycleThreshold(threshold: Nat)` · `setProductCanisterIds(prop: Text, job: Text, quote: Text, payment: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Listing Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `createBidRequest` | update | `(propertyId: Text, address: Text, city: Text, county: Text, zipCode: Text, homeownerEmail: Text, beds: ?Nat, baths: ?Nat, sqft: ?Nat, targetListDate: Int, desiredSalePrice: ?Nat, notes: Text, windowDays: WindowDays)` | Homeowner creates a listing bid request (FSBO) |
| `getMyBidRequests` | query | `()` | Caller's bid requests |
| `getBidRequest` | query | `(id: Text)` | Get a bid request by ID |
| `cancelBidRequest` | update | `(id: Text)` | Cancel a bid request |
| `getOpenBidRequests` | query | `()` | All open requests (agent view) |
| `submitProposal` | update | `(requestId: Text, commissionBps: Nat, suggestedListCents: Nat, cmaSummary: Text, marketingPlan: Text, marketingCommitments: [Text], estimatedDaysOnMarket: Nat, includedServices: [Text], validUntil: Int, coverLetter: Text)` | Agent submits a listing proposal |
| `getProposalsForRequest` | query | `(requestId: Text)` | All proposals for a request |
| `getMyProposals` | query | `()` | Agent's submitted proposals |
| `acceptProposal` | update | `(proposalId: Text)` | Homeowner accepts an agent proposal |
| `metrics` | query | `()` | Listing canister metrics |

### Proposals & fee

| Method | Type | Signature | Description |
|---|---|---|---|
| `withdrawProposal` | update | `(proposalId: Text)` | Agent withdraws their proposal |
| `postMessage` | update | `(proposalId: Text, rawBody: Text, authorRole: MessageRole)` | Post a message on a proposal's thread |
| `getPlatformFee` | query | `()` | Current Bid to List platform fee, in cents ($399 default) |
| `markListingFeePaid` | update | `(requestId: Text, proposalId: Text)` | Called only from the settled Stripe webhook (via an admin-held identity, never a client). |
| `getCompsMedian` | query | `(zipCode: Text)` | Comparable-sales median for a zip code |

### Bid to List licensing

Bid to List is closed (`createBidRequest` and `submitProposal` refused) until an admin sets HomeGentic's brokerage licence and opens it. A bid needs a verified brokerage whose broker approved the agent (`agent.bidderBrokerage`).

| Method | Type | Signature | Description |
|---|---|---|---|
| `getBidToListInfo` | query | `()` | Whether Bid to List is open, HomeGentic's brokerage name, licence and broker of record, and the brokerages affiliated with that broker |
| `affiliateHasBid` | query | `(requestId: Text)` | Whether an affiliated brokerage has a live or winning bid on the request; never which bid |
| `setHomeGenticBrokerage` | update | `(name: Text, licenseNumber: Text, brokerOfRecord: Text)` | Admin: HomeGentic's licensed brokerage |
| `setBidToListOpen` | update | `(open: Bool)` | Admin: open or close Bid to List to new requests and bids; opening needs the licence set |
| `setAffiliatedBrokerages` | update | `(list: [AffiliatedBrokerage])` | Admin: replace the list of brokerages the broker of record also owns |

### FSBO listings

| Method | Type | Signature | Description |
|---|---|---|---|
| `activateFsboListing` | update | `(listing: PublicFsboListing)` | Publish or update a public FSBO listing |
| `deactivateFsboListing` | update | `(propertyId: Text)` | Take a FSBO listing down |
| `listActiveFsboListings` | query | `()` | All active public FSBO listings |
| `addListingPhoto` | update | `(propertyId: Text, photoId: Text)` | Attach an uploaded photo to a listing |
| `removeListingPhoto` | update | `(propertyId: Text, photoId: Text)` | Detach a photo from a listing |
| `reorderListingPhotos` | update | `(propertyId: Text, photoIds: [Text])` | Set listing photo order |
| `getListingPhotos` | query | `(propertyId: Text)` | Listing photo IDs in display order |
| `flagPhotoForReview` | update | `(photoId: Text)` | Flag a listing photo for moderation |
| `reviewPhoto` | update | `(photoId: Text)` | Admin: clear a flagged photo |
| `getPhotoReviewState` | query | `(photoId: Text)` | Moderation state of a listing photo |
| `addPanorama` | update | `(propertyId: Text, roomLabel: Text, photoId: Text)` | Attach a 360° panorama to a room |
| `removePanorama` | update | `(propertyId: Text, roomLabel: Text)` | Remove a room's panorama |
| `getPanoramas` | query | `(propertyId: Text)` | All panoramas for a listing |
| `propertyTransferred` | update | `(propertyId: Text, to: ?Principal)` | `property` only: a home changed hands. Takes the listing down unless `to`, the new owner, put it up |

**Admin / Lifecycle:** `setPropertyCanisterId(id: Text)` · `setJobCanisterId(id: Text)` · `setReportCanisterId(id: Text)` · `setMarketCanisterId(id: Text)` · `setAgentCanisterId(id: Text)` · `setFeeCanisterId(id: Text)` · `setPhotoCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `metrics()`

---

## Agent Canister

Realtor profiles and performance tracking.

| Method | Type | Signature | Description |
|---|---|---|---|
| `register` | update | `(args: RegisterArgs)` | Register as a realtor agent |
| `getMyProfile` | query | `()` | Caller's agent profile |
| `getProfile` | query | `(agentId: Principal)` | Get agent profile by principal |
| `getAllProfiles` | query | `()` | List all agent profiles |
| `updateProfile` | update | `(args: UpdateArgs)` | Update agent profile |
| `addReview` | update | `(args: AddReviewArgs)` | Submit a review for an agent |
| `getReviews` | query | `(agentId: Principal)` | All reviews for an agent |
| `verifyAgent` | update | `(agentId: Principal)` | Admin: mark agent as verified. Refused until the agent has confirmed a licence check for the licence on their profile |
| `startLicenceCheck` | update | `(agentId: Principal)` | Admin: start a 30-day licence check and get its 8-character code, to send to the email or phone the state licence record lists (not the profile's contact). A new call replaces the old code. Logged in `audit` (without the code) |
| `confirmLicenceCheck` | update | `(code: Text)` | The agent enters the code; 5 wrong tries end the check |
| `getMyLicenceCheck` | query | `()` | The caller's check: licence, expiry, whether confirmed (never the code) |
| `getLicenceCheck` | query | `(agentId: Principal)` | Admin: an agent's check (never the code) |

**Brokerages.** Bid to List referral fees are paid broker to broker. A broker signs the brokerage up on the current referral agreement, agents join it and the broker approves them, and an admin checks its licence.

| Method | Type | Signature | Description |
|---|---|---|---|
| `getReferralAgreementVersion` | query | `()` | The referral agreement version `registerBrokerage` must carry |
| `registerBrokerage` | update | `(args: BrokerageArgs)` | Sign a brokerage up as its broker (again by the same broker: update it; changed licence details or billing email drop verification). Only a verified agent can, under the broker licence on their own agent profile. Licence numbers are trimmed and upper-cased; sign-ups pause while 500 wait for a check |
| `getMyBrokerage` | query | `()` | The brokerage the caller is the broker of |
| `getBrokerage` | query | `(licenseNumber: Text)` | Public: name and whether it is verified |
| `joinBrokerage` | update | `(licenseNumber: Text)` | An agent asks to join; needs an agent profile |
| `leaveBrokerage` | update | `()` | An agent leaves their brokerage |
| `getMyMembership` | query | `()` | The caller's brokerage and whether the broker approved them |
| `approveAgent` / `removeBrokerageAgent` | update | `(agentId: Principal)` | The broker approves, or removes, an agent |
| `getBrokerageAgents` | query | `()` | The broker's agents and requests to join |
| `getAllBrokerages` | query | `()` | Admin: every brokerage, unverified first |
| `verifyBrokerage` / `revokeBrokerage` | update | `(licenseNumber: Text)` | Admin: after checking the licence with the state (verify needs the broker still verified under that licence). Revoking an unverified brokerage removes it and frees its licence number. Both logged in `audit` |
| `clearUnverifiedBrokerages` | update | `()` | Admin: remove every unverified brokerage (frees the 500-place queue); returns how many. Logged in `audit` |
| `bidderBrokerage` | query | `(agentId: Principal)` | Admins, `listing` and contact readers: the brokerage that pays if the agent's bid is chosen (null unless verified and approved) |
| `recordListingClose` | update | `(agentId: Principal, daysOnMarket: Nat)` | Admin or the listing canister: count a closed sale. Listing calls it when `property.claimTransfer` hands over a home whose Bid to List auction was awarded in the last year (once per award; days on market from the award to the transfer) |
| `metrics` | query | `()` | Agent canister metrics |
| `getAgentsForCity` | query | `(city: Text, limit: Nat)` | Cities are matched lowercase; caller passes an already-lowercased city. |
| `getProfilesByCounty` | query | `(county: Text)` | Agent profiles serving a county |
| `isVerifiedAgent` | query | `(principal: Principal)` | Whether a principal is a verified agent |
| `countVerifiedAgentsForCities` | query | `(cities: [Text])` | Verified agents serving each city (trimmed, case-insensitive), in order; at most 20 cities. Open to anonymous callers (counts only). Used by `/sell`, the dashboard card and Home Pulse |
| `revokeAgent` | update | `(agentId: Principal)` | Withdraw a lapsed/failed licence (admin). |
| `setCardOnFile` | update | `(onFile: Bool)` | Mark the caller's card on file as authorized (A1 step 3). |

**Admin / Lifecycle:** `setListingCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `initAdmins(newAdmins: [Principal], nonce: Text)` · `addAdmin(newAdmin: Principal)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `metrics()`

---

## Recurring Canister

| Method | Type | Signature | Description |
|---|---|---|---|
| `createRecurringService` | update | `(propertyId: Text, serviceType: RecurringServiceType, providerName: Text, providerLicense: ?Text, providerPhone: ?Text, frequency: Frequency, startDate: Text, contractEndDate: ?Text, notes: ?Text)` | Create a recurring service contract (HVAC, pest, landscaping, etc.) |
| `getRecurringService` | query | `(serviceId: Text)` | Get a service contract by ID |
| `getByProperty` | update | `(propertyId: Text)` | All recurring services for a property (live access check with `property`) |
| `getScheduleForProperties` | composite query | `(propertyIds: [Text])` | Services on up to 100 properties plus their visit logs (newest first), in one call; same access rule as `getByProperty` |
| `updateStatus` | update | `(serviceId: Text, status: ServiceStatus)` | Update service status |
| `attachContractDoc` | update | `(serviceId: Text, photoId: Text)` | Attach a contract document |
| `addVisitLog` | update | `(serviceId: Text, visitDate: Text, note: ?Text)` | Log a service visit |
| `getVisitLogs` | query | `(serviceId: Text)` | All visit logs for a service |

**Admin / Lifecycle:** `setUpdateRateLimit(n: Nat)` · `setReadRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Bills Canister

Utility bills and fixed recurring housing costs per property. Tier-gated via `payment`. Writes are limited to 30 a minute per caller (`#RateLimited`).

| Method | Type | Signature | Description |
|---|---|---|---|
| `addBill` | update | `(args: AddBillArgs)` | Add a bill record for a property. |
| `getBillsForProperty` | update | `(propertyId: Text)` | Return a property's bills: all of them for anyone with a role on the property (owner, co-owner, manager, viewer), otherwise only the caller's own. |
| `getBillsForProperties` | composite query | `(propertyIds: [Text])` | `getBillsForProperty` for up to 100 properties in one call |
| `getUsageTrend` | update | `(propertyId: Text, billType: BillType, months: Nat)` | Return usage-tracked periods for (propertyId, billType) sorted chronologically, limited to the last `months` months. |
| `deleteBill` | update | `(id: Text)` | Delete a bill. |
| `addRecurringExpense` | update | `(propertyId: Text, fields: RecurringExpenseFields)` | Add a fixed recurring housing cost. |
| `getRecurringExpensesForProperty` | update | `(propertyId: Text)` | Return a property's recurring expenses, oldest start first. |
| `updateRecurringExpense` | update | `(id: Text, fields: RecurringExpenseFields)` | Replace the editable fields of a recurring expense (e.g. |
| `deleteRecurringExpense` | update | `(id: Text)` | Delete a recurring expense. |
| `propertyTransferred` | update | `(propertyId: Text, at: Int)` | `property` only: a home was sold. Deletes the mortgage, home insurance, property tax and other costs entered up to `at`; utility bills and HOA dues stay |

**Admin / Lifecycle:** `setPropertyCanisterId(id: Text)` · `setPaymentCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setReadRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `metrics()`

---

## AI Proxy Canister

Handles IC HTTP outcalls: permit imports (ArcGIS / OpenPermit) and transactional email (Resend). All email methods require the Resend API key to be set via `setResendApiKey`.

| Method | Type | Signature | Description |
|---|---|---|---|
| `sendEmail` | update | `(to: Text, subject: Text, html: Text, text: ?Text, replyTo: ?Text, from: ?Text)` | Send a transactional email via Resend |
| `sendInviteEmail` | update | `(to: Text, contractorName: ?Text, propertyAddress: Text, serviceType: Text, amount: ?Nat, verifyUrl: Text)` | Branded contractor job co-sign invite |
| `sendJobMatchEmail` | update | `(contractorEmail: Text, jobId: Text, serviceType: Text, zipCode: Text)` | Notify a contractor of a new job match; trusted-canister-only |
| `getPriceBenchmark` | query | `(service: Text, zip: Text)` | Typical U.S. price range (fixed national figures, `source: "national"`) |
| `instantForecast` | query | `(address: Text, yearBuilt: Nat, state: ?Text, _overrides: Text)` | 10-year maintenance forecast |
| `importPermits` | update | `(address: Text, city: Text, state: Text, zip: Text)` | Fetch + import permits from ArcGIS/OpenPermit |
| `emailUsage` | query | `()` | Resend usage summary |
| `getKeyStatus` | query | `()` | Which API keys are configured |
| `getMetrics` | query | `()` | Canister metrics |
| `checkReport` | query | `(address: Text)` | Whether a HomeGentic report exists for an address |
| `requestReport` | update | `(address: Text, _buyerEmail: Text)` | Buyer requests a report for an address |
| `lookupPropertyDetails` | update | `(address: Text, city: Text, state: Text, zip: Text)` | Public-record property details (HTTP outcall) |
| `lookupYearBuilt` | query | `(address: Text)` | Cached year-built lookup for an address |
| `health` | query | `()` | Health check |

**`sendJobMatchEmail` caller restriction:** only principals added via `addTrustedCanister` or admins may call this. The job canister is wired as a trusted canister during deploy.

**Admin / Lifecycle:** `transformResponse(args: TransformArgs)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `setResendApiKey(key: Text)` · `setOpenPermitApiKey(key: Text)` · `setAttomApiKey(key: Text)` · `setResendFromAddress(addr: Text)` · `addTrustedCanister(p: Principal)` · `removeTrustedCanister(p: Principal)` · `getTrustedCanisters()` · `setUpdateRateLimit(n: Nat)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `getMetrics()`

---

## Fee Canister

Bid to List platform-fee ledger. A fee is recorded Owed when a homeowner accepts a proposal and becomes Paid only on a settled Stripe webhook, which is also what releases identities in `listing`.

| Method | Type | Signature | Description |
|---|---|---|---|
| `recordFeeOwed` | update | `(requestId: Text, proposalId: Text, agentId: Principal, homeownerId: Principal, amountCents: Nat)` | Create a fee-owed record on selection. |
| `markFeeInvoiced` | update | `(feeId: Text)` | Admin: mark a fee invoiced |
| `markFeePaid` | update | `(feeId: Text)` | Called only from the settled Stripe webhook (via an admin-held identity). |
| `relayMarkPlatformFeePaidBy` | update | `(feeId: Text, proposalId: Text, paymentRef: Text)` | Stripe relay: the agent's payment settled. Marks the fee Paid and has `listing` release both sides' details. `#InvalidInput` when the award can't happen any more (the fee is then Waived) and `#AlreadyExists` for a second payment: the Worker refunds both |
| `recordBrokerageFeeOwed` | update | `(requestId: Text, proposalId: Text, agentId: Principal, homeownerId: Principal, amountCents: Nat, payer: FeePayer)` | `listing` (or an admin): the fee on selection, owed by the winning agent's brokerage |
| `getBrokerageFees` | query | `()` | The broker's fees: what their brokerage owes or paid |
| `relayGetFeePayer` | query | `(feeId: Text)` | Stripe relay: the brokerage that owes a fee, so only its broker can pay and the receipt goes to its billing email |
| `waiveFee` | update | `(feeId: Text)` | Admin: 30-day "we did not sign" refund path (H6 / A3's stated refund term), or a fee not charged. Completes the award like a payment |
| `getMyFees` | query | `()` | Caller's fee records (agent) |
| `getAllFees` | query | `()` | Admin: all fee records |
| `getFeesDue` | query | `()` | Admin: fees still Owed or Invoiced |

**Contractor Free referral fee** (3% of an accepted bid, $20 minimum). `quote` records bids and acceptances, `job` reports verified jobs, and the voice Worker (a referral relay) saves cards and reports charges. Status: `Pending` (accepted, job not verified) → `Due` → `Paid`, or `PaymentFailed` (card declined, invoice sent) → `Paid`; an admin can `Waive` anything unpaid.

| Method | Type | Signature | Description |
|---|---|---|---|
| `referralBidAllowed` | query | `(contractor: Principal)` | `#ok`, `#needsCard`, or `#overdue` (a declined fee unpaid 30 days). Asked by `quote` before a non-ContractorPro bid; a contractor may ask about themselves |
| `recordReferralBid` | update | `(bid: ReferralBid)` | `quote` only: a bid that carries the fee (the plan at bid time decides) |
| `recordReferralAccepted` | update | `(quoteId: Text)` | `quote` only: opens a `Pending` fee for an accepted bid that carries one |
| `recordReferralJobVerified` | update | `(jobId: Text, contractor: Principal, propertyId: Text, serviceType: Text)` | `job` only: makes the matching pending fee `Due`; with none, a bid by the same contractor on the same home and trade in the last 180 days becomes a `Due` fee (`reason = "off_app_job"`) |
| `takeDueReferralFees` | update | `()` | Relay: moves pending fees 60 days past acceptance to `Due`, then returns every `Due` fee with the card to charge |
| `relayMarkReferralFeePaid` | update | `(feeId: Text, paymentRef: Text)` | Relay: charge or invoice settled (idempotent) |
| `relayMarkReferralFeeFailed` | update | `(feeId: Text, paymentRef: Text, payUrl: Text)` | Relay: card declined; `payUrl` is the Stripe invoice sent instead |
| `relaySetReferralCard` | update | `(contractor: Principal, card: ReferralCard)` | Relay: card saved through Stripe Checkout (setup mode), with the terms version agreed |
| `getMyReferralCard` | query | `()` | Caller's saved card (brand, last four, when agreed) |
| `getMyReferralFees` | query | `()` | Caller's referral fees |
| `getAllReferralFees` | query | `()` | Admin: every referral fee |
| `waiveReferralFee` | update | `(feeId: Text, note: Text)` | Admin: cancel an unpaid fee; the note is shown to the contractor |

**Admin / Lifecycle:** `setQuoteCanisterId(id: Text)` · `setJobCanisterId(id: Text)` · `addReferralRelay(p: Principal)` · `removeReferralRelay(p: Principal)` · `setListingCanisterId(id: Text)` · `setUpdateRateLimit(n: Nat)` · `setBootstrapNonce(nonce: Text)` · `initAdmins(newAdmins: [Principal], nonce: Text)` · `addAdmin(newAdmin: Principal)` · `removeAdmin(target: Principal)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `metrics()`

---

## Referrals Canister

Shareable referral codes (`HG-000001`) and $10 credits. **Not used by the app:** neighbour referral credits were removed on 2026-10-26, nothing calls this canister and payment no longer reports conversions to it.

| Method | Type | Signature | Description |
|---|---|---|---|
| `getMyCode` | update | `()` | Get (or lazily create) the caller's unique referral code. |
| `useReferralCode` | update | `(code: Text)` | Record that the caller is signing up via `code`. |
| `markConverted` | update | `(referee: Principal)` | Mark a referee as converted (first paid month complete). |
| `getMyReferrals` | query | `()` | All referrals made by the caller (people who used their code). |
| `getCreditBalance` | query | `()` | Credit balance in cents (1000 = $10.00). |

**Admin / Lifecycle:** `setPaymentCanisterId(id: Text)` · `setBootstrapNonce(nonce: Text)` · `addAdmin(p: Principal, nonce: Text)` · `pause(durationSeconds: ?Nat)` · `unpause()` · `metrics()`

---

## Audit Canister

Append-only log of privileged actions. Source canisters call `log()` fire-and-forget after admin operations; reads are admin-only and entries can never be edited or deleted.

| Method | Type | Signature | Description |
|---|---|---|---|
| `log` | update | `(canister: Text, action: Text, subject: ?Principal, detail: Text)` | Append a new audit entry. |
| `getEntries` | update | `(from: Nat, limit: Nat)` | Paginated read. |
| `getEntriesByCallerAndAction` | update | `(target: Principal, action: Text)` | Filtered read by the source caller principal and action string. |

**Admin / Lifecycle:** `setBootstrapNonce(nonce: Text)` · `addAdmin(newAdmin: Principal, nonce: Text)` · `removeAdmin(target: Principal)` · `addTrustedCanister(canisterId: Principal)` · `metrics()`
