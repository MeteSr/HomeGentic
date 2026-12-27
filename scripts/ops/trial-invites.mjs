#!/usr/bin/env node
// Make the pilot's free-trial invite codes: 90 days of Pro or ContractorPro
// with no card up front (packages/shared/src/trialInvite.ts). One code per
// invited person; each starts one trial for one account.
//
//   TRIAL_INVITE_SECRET=<the voice Worker's secret> \
//     node --experimental-strip-types scripts/ops/trial-invites.mjs \
//       --app https://homegentic.app [--days 30] pro:jane2026 contractor:bobroof1
//
// Prints, per person: id, plan, code, the link to send them and the last day
// (UTC) it works. The id is yours to choose (6-24 lowercase letters and
// digits); keep a note of who has which, since the Worker records which
// account used each id, and TRIAL_REVOKED_IDS stops a code by its id.
import { INVITE_DAYS, makeTrialInvite, parseTrialInvite, trialInviteLink } from "../../packages/shared/src/trialInvite.ts";

const PLANS = { pro: "Pro", contractor: "ContractorPro" };

async function main(argv) {
  const secret = process.env.TRIAL_INVITE_SECRET ?? "";
  if (!secret) throw new Error("Set TRIAL_INVITE_SECRET to the voice Worker's secret (docs/SECRETS.md).");
  let app = "https://homegentic.app";
  let days = INVITE_DAYS;
  const people = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--app") app = argv[++i] ?? "";
    else if (argv[i] === "--days") days = Number(argv[++i]);
    else people.push(argv[i]);
  }
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("--days must be a whole number from 1 to 365.");
  const expiresOn = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  if (!people.length) throw new Error("Name at least one person as pro:<id> or contractor:<id>.");
  const rows = [];
  for (const p of people) {
    const [plan, id] = p.split(":");
    const tier = PLANS[plan];
    if (!tier || !id) throw new Error(`"${p}" isn't pro:<id> or contractor:<id>.`);
    const code = await makeTrialInvite(tier, id, secret, expiresOn);
    rows.push([id, tier, code, trialInviteLink(app, code), parseTrialInvite(code).expiresOn].join("\t"));
  }
  console.log(["id", "plan", "code", "link", "last day (UTC)"].join("\t"));
  for (const r of rows) console.log(r);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`trial-invites: ${err.message}`);
  process.exit(1);
});
