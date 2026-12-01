/**
 * The HomeGentic app's tools for ChatGPT and Claude (v1: reads plus opening a quote request, which can be
 * cancelled). Each runs as the signed-in user through the actors in McpContext, so the canisters' own
 * access checks decide what comes back. Descriptions say what a tool reads or changes and nothing else:
 * no instructions to the assistant (same rule as the canisters' getApiDoc).
 */
import {
  queryHomeRecords,
  type HomeRecordSource,
  type HomeRecordsInput,
  type OqlActor,
} from "../../../../packages/shared/src/homeRecords";
import { nationalPriceRange } from "../../../../packages/shared/src/nationalPrices";
import { SERVICE_TYPES, serviceTypeKey, serviceTypeLabel } from "../../../../packages/shared/src/serviceTypes";
import { canisterErrorMessage } from "../../../../packages/shared/src/canisterError";
import type { _SERVICE as QuoteService } from "../../../../packages/shared/src/types/quote";
import type { _SERVICE as PropertyService } from "../../../../packages/shared/src/types/property";
import { HOMEGENTIC_TOOLS } from "../../tools";

export interface McpContext {
  /** The signed-in user's principal (text). */
  principal: string;
  /** Canister actors that sign as the user. */
  actors: {
    quote(): Promise<Pick<QuoteService, "createQuoteRequest">>;
    property(): Promise<Pick<PropertyService, "getMyProperties">>;
    oql(source: HomeRecordSource): Promise<OqlActor>;
  };
}

export interface ToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  run(input: Record<string, unknown>, ctx: McpContext): Promise<ToolResult>;
}

const ok = (text: string, structuredContent?: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text }],
  ...(structuredContent && { structuredContent }),
});
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const UNREACHABLE = "Couldn't reach HomeGentic just now. Try again shortly.";

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const usd = (cents: number) => "$" + Math.round(cents / 100).toLocaleString("en-US");
const TRADES = SERVICE_TYPES.map((s) => s.label);
const URGENCY: Record<string, string> = { low: "Low", medium: "Medium", high: "High", emergency: "Emergency" };

type Home = { id: string; address: string; city: string; state: string; zipCode: string; yearBuilt: number };

async function myHomes(ctx: McpContext): Promise<Home[]> {
  const list = await (await ctx.actors.property()).getMyProperties();
  return list
    .filter((p) => p.isActive)
    .map((p) => ({
      id: p.id,
      address: p.address,
      city: p.city,
      state: p.state,
      zipCode: p.zipCode,
      yearBuilt: Number(p.yearBuilt),
    }));
}

const inAppRecords = HOMEGENTIC_TOOLS.find((t) => t.name === "query_home_records")!;

export const MCP_TOOLS: McpTool[] = [
  {
    name: "list_my_homes",
    title: "List my homes",
    description:
      "Lists the homes the signed-in HomeGentic user owns, with each home's id, address and year built. Read-only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
    async run(_input, ctx) {
      let homes: Home[];
      try {
        homes = await myHomes(ctx);
      } catch {
        return fail(UNREACHABLE);
      }
      if (homes.length === 0) return ok("No homes on this HomeGentic account yet.", { homes: [] });
      const lines = homes.map(
        (h) => `- ${h.address}, ${h.city}, ${h.state} ${h.zipCode} (id ${h.id}, built ${h.yearBuilt})`,
      );
      return ok(`Homes on this HomeGentic account:\n${lines.join("\n")}`, { homes });
    },
  },
  {
    name: "query_home_records",
    title: "Look up home records",
    description: inAppRecords.description,
    inputSchema: { ...inAppRecords.parameters, additionalProperties: false },
    annotations: READ,
    async run(input, ctx) {
      const r = await queryHomeRecords(input as unknown as HomeRecordsInput, (s) => ctx.actors.oql(s));
      return r.success ? ok(JSON.stringify(r.data), r.data) : fail(r.error ?? UNREACHABLE);
    },
  },
  {
    name: "get_price_range",
    title: "Typical price range",
    description:
      "The typical U.S. price range (low, median, high) for a kind of home service work. A national figure, not a quote and not local pricing. Read-only.",
    inputSchema: {
      type: "object",
      properties: { service_type: { type: "string", enum: TRADES, description: "The kind of work" } },
      required: ["service_type"],
      additionalProperties: false,
    },
    annotations: READ,
    async run(input) {
      const label = String(input.service_type ?? "");
      const r = nationalPriceRange(label);
      if (!r) return fail(`Unknown service type. Use one of: ${TRADES.join(", ")}.`);
      return ok(
        `${serviceTypeLabel(label)}: typical U.S. range ${usd(r.low)} to ${usd(r.high)}, median ${usd(r.median)}. A national figure, not a quote; prices vary by home and area.`,
        {
          serviceType: serviceTypeLabel(label),
          lowCents: r.low,
          medianCents: r.median,
          highCents: r.high,
          basis: "national",
        },
      );
    },
  },
  {
    name: "create_quote_request",
    title: "Request quotes from contractors",
    description:
      "Opens a quote request for one of the user's homes so licensed contractors on HomeGentic can send bids. Contractors see the kind of work, the description, the urgency and the ZIP code. Free accounts can have 3 open requests. The user can cancel the request in the app; nothing is booked or paid.",
    inputSchema: {
      type: "object",
      properties: {
        property_id: { type: "string", description: "The home's id, from list_my_homes" },
        service_type: { type: "string", enum: TRADES, description: "The kind of work" },
        description: { type: "string", maxLength: 1000, description: "What needs doing, in the user's words" },
        urgency: { type: "string", enum: Object.keys(URGENCY) },
      },
      required: ["property_id", "service_type", "description", "urgency"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async run(input, ctx) {
      const key = serviceTypeKey(String(input.service_type ?? ""));
      if (!key) return fail(`Unknown service type. Use one of: ${TRADES.join(", ")}.`);
      const urgency = URGENCY[String(input.urgency ?? "")];
      if (!urgency) return fail("urgency must be low, medium, high or emergency.");
      const description = typeof input.description === "string" ? input.description.trim() : "";
      if (!description || description.length > 1000) return fail("description must be 1 to 1,000 characters.");

      let home: Home | undefined;
      try {
        home = (await myHomes(ctx)).find((h) => h.id === input.property_id);
      } catch {
        return fail(UNREACHABLE);
      }
      if (!home) return fail("That property id isn't one of your homes. Call list_my_homes for the ids.");

      let result: Awaited<ReturnType<QuoteService["createQuoteRequest"]>>;
      try {
        result = await (
          await ctx.actors.quote()
        ).createQuoteRequest(
          home.id,
          { [key]: null } as never,
          description,
          { [urgency]: null } as never,
          [home.zipCode],
          [],
          [],
          [],
          [],
        );
      } catch {
        return fail(UNREACHABLE);
      }
      if ("err" in result) return fail(canisterErrorMessage(result.err));
      const id = result.ok.id;
      return ok(
        `Opened quote request ${id} for ${serviceTypeLabel(key)} at ${home.address}. Contractors who do this work near ${home.zipCode} can now send bids; the user compares and accepts them in the HomeGentic app.`,
        { requestId: id, propertyId: home.id },
      );
    },
  },
];
