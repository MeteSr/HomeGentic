/**
 * Canister actors that sign as a connected assistant's grant (src/mcp/oauth.ts), so every call carries the
 * user's own principal and the canisters' access checks apply as in the app. Canister ids are the Worker's
 * CANISTER_ID_* settings; a source whose id is missing fails that call, not the others.
 */
import { Actor, HttpAgent, type SignIdentity } from "@icp-sdk/core/agent";
import { idlFactory as quoteIdl } from "../../../../packages/shared/src/declarations/quote";
import { idlFactory as propertyIdl } from "../../../../packages/shared/src/declarations/property";
import { idlFactory as jobIdl } from "../../../../packages/shared/src/declarations/job";
import { idlFactory as billsIdl } from "../../../../packages/shared/src/declarations/bills";
import { idlFactory as maintenanceIdl } from "../../../../packages/shared/src/declarations/maintenance";
import { idlFactory as recurringIdl } from "../../../../packages/shared/src/declarations/recurring";
import { idlFactory as sensorIdl } from "../../../../packages/shared/src/declarations/sensor";
import type { HomeRecordSource } from "../../../../packages/shared/src/homeRecords";
import { icHost } from "../../icHost";
import type { McpContext } from "./tools";

const OQL: Record<HomeRecordSource, { idl: unknown; env: string }> = {
  job: { idl: jobIdl, env: "CANISTER_ID_JOB" },
  bills: { idl: billsIdl, env: "CANISTER_ID_BILLS" },
  property: { idl: propertyIdl, env: "CANISTER_ID_PROPERTY" },
  maintenance: { idl: maintenanceIdl, env: "CANISTER_ID_MAINTENANCE" },
  recurring: { idl: recurringIdl, env: "CANISTER_ID_RECURRING" },
  sensor: { idl: sensorIdl, env: "CANISTER_ID_SENSOR" },
};

/** The Worker setting each canister id comes from, for /health and the docs. */
export const MCP_CANISTER_IDS = ["CANISTER_ID_QUOTE", ...new Set(Object.values(OQL).map((s) => s.env))];

export function grantActors(identity: SignIdentity): McpContext["actors"] {
  let agent: Promise<HttpAgent> | undefined;
  const make = async <T>(idl: unknown, envName: string): Promise<T> => {
    const canisterId = process.env[envName];
    if (!canisterId) throw new Error(`${envName} is not set`);
    const { host, rootKey } = icHost();
    agent ??= HttpAgent.create({ host, identity, rootKey });
    return Actor.createActor(idl as never, { agent: await agent, canisterId }) as T;
  };
  return {
    quote: () => make(quoteIdl, "CANISTER_ID_QUOTE"),
    property: () => make(propertyIdl, "CANISTER_ID_PROPERTY"),
    oql: (source) => make(OQL[source].idl, OQL[source].env),
  };
}
