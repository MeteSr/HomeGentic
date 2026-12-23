# Wind-down plan

What HomeGentic does if it ever stops operating. The Terms of Service
("If HomeGentic Shuts Down") and the FAQ promise users:

- an email to every account at least **90 days** before new records stop;
- then a **read-only** service where they can sign in, view and export
  everything for at least **12 months**;
- signed copies that stay checkable after that (they need only the public key
  inside them: `signed-copies/HOW-TO-CHECK.txt` in every export).

Change those numbers only together with the Terms, the FAQ and the landing
footer (their tests: `TermsOfServicePage.test.tsx`, `FAQPage.test.tsx`,
`LandingPage.test.tsx`).

## Reserve

Keep enough cycles to run every canister read-only for the notice period plus
the 12-month window (about 15 months of today's burn; the Cycle Watchdog
summary shows the current rate), and enough on Cloudflare (Workers + R2) to
serve photos and sign-in for the same time. This is part of the launch ops
list in `DEPLOY_CHECKLIST.md`.

## Steps

1. **Decide the dates.** Notice day, read-only day (at least 90 days later),
   last day (at least 12 months after read-only day).
2. **Notice day.** Email every account (Resend, from the auth canister's
   profile emails), put a banner on the web and mobile apps, and stop taking
   new Pro sign-ups and renewals in Stripe. Refund unused Pro time pro rata.
3. **Read-only day.** Run `pause(null)` (no expiry) on every canister from an
   admin identity. Paused canisters reject writes with `#Paused`; the reads the
   app and the export use don't check the pause flag (job's
   `getJobsForProperty`, report's `listShareLinks`, property's queries), so
   sign-in, viewing and Settings → Privacy → Download My Data keep working.
   Before notice day, check that on testnet: pause everything, then run an
   export. Leave the voice Worker running for photo files and
   signed copies; turn off the assistant routes, Stripe, quotes and Bid to
   List. Keep the Cycle Watchdog on.
4. **During the window.** Send a reminder email at 6 months and 1 month
   before the last day.
5. **Last day.** Take a final off-chain backup (`Off-chain Backup` workflow),
   then stop the canisters. Keep the report canister's public key published
   on `/verify-record` (a static page) so signed copies can still be checked
   against it.
