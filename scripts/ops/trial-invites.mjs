#!/usr/bin/env node
// Make the pilot's free-trial invite codes: 90 days of Pro or ContractorPro
// with no card up front (packages/shared/src/trialInvite.ts). One code per
// invited person; each starts one trial for one account.
//
//   TRIAL_INVITE_SECRET=<the voice Worker's secret> \
//     node --experimental-strip-types scripts/ops/trial-invites.mjs \
//       --app https://homegentic.app pro:jane2026 contractor:bobroof1
//
// Prints, per person: id, plan, code and the link to send them. The id is
// yours to choose (6-24 lowercase letters and digits); keep a note of who has
// which, since the Worker records which account used each id.
import { makeTrialInvite, trialInviteLink } from "../../packages/shared/src/trialInvite.ts";

const PLANS = { pro: "Pro", contractor: "ContractorPro" };

async function main(argv) {
  const secret = process.env.TRIAL_INVITE_SECRET ?? "";
  if (!secret) throw new Error("Set TRIAL_INVITE_SECRET to the voice Worker's secret (docs/SECRETS.md).");
  let app = "https://homegentic.app";
  const people = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--app") app = argv[++i] ?? "";
    else people.push(argv[i]);
  }
  if (!people.length) throw new Error("Name at least one person as pro:<id> or contractor:<id>.");
  const rows = [];
  for (const p of people) {
    const [plan, id] = p.split(":");
    const tier = PLANS[plan];
    if (!tier || !id) throw new Error(`"${p}" isn't pro:<id> or contractor:<id>.`);
    const code = await makeTrialInvite(tier, id, secret);
    rows.push([id, tier, code, trialInviteLink(app, code)].join("\t"));
  }
  console.log(["id", "plan", "code", "link"].join("\t"));
  for (const r of rows) console.log(r);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`trial-invites: ${err.message}`);
  process.exit(1);
});
