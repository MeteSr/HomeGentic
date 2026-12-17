/// <reference types="@cloudflare/workers-types" />
/**
 * Sign-in for the HomeGentic app in ChatGPT and Claude (plans/homegentic-mcp-app-design.md).
 *
 * The Worker is the OAuth 2.1 authorization server (workers-oauth-provider: discovery, PKCE, tokens,
 * revocation, Dynamic Client Registration and Client ID Metadata Documents) and the MCP resource at /mcp.
 *
 *   /authorize (GET)   consent page on this origin: which assistant, where access goes, what it can do
 *   /authorize (POST)  approve: make an Ed25519 key for this grant, keep its secret in the encrypted
 *                      upstream record, send the browser to homegentic.app/connect with the public half
 *   /connect           (frontend) Internet Identity delegates to that key, for at most 30 days, from
 *                      HomeGentic's derivation origin, so the principal is the user's own
 *   /mcp/callback      check the delegation is to our key and not expired or too long, check a canister
 *                      accepts it, then finish: the key and delegation become the grant's props, which
 *                      the library encrypts with a key only the token holder can unwrap
 *   /mcp               tool calls sign as that delegation (src/mcp/server.ts)
 *
 * Mete's call (2026-12-01): HomeGentic may hold these grants, encrypted, for at most 30 days, and the user
 * can disconnect any time in Settings → AI assistants (listMcpGrants / revokeMcpGrant).
 * Off unless MCP_ORIGIN is set.
 */
import {
  OAuthAuthorizationServer,
  OAuthResourceServer,
  OAuthError,
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type OAuthHelpers,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";
import type { SignIdentity } from "@icp-sdk/core/agent";
import { DelegationChain, DelegationIdentity, Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { escapeHtml } from "../security";
import { handleMcp, type McpContext } from "./server";

/** Longest a grant may live: Internet Identity's own session cap. */
export const MAX_GRANT_MS = 30 * 24 * 60 * 60 * 1000;
/** Clock slack allowed on the delegation's expiry. */
const SKEW_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_S = 3600;
const SCOPE = "homegentic";

export interface McpEnv {
  OAUTH_KV: KVNamespace;
  /** This Worker's public origin, e.g. https://agent.homegentic.app. Unset = feature off. */
  MCP_ORIGIN?: string;
  /** Where /connect lives. */
  FRONTEND_ORIGIN?: string;
}

export interface McpRouteDeps {
  /** Canister actors that sign as `identity`. */
  actorsFor(identity: SignIdentity): McpContext["actors"];
  /** Rejects when a canister refuses the identity (a forged or broken chain). Default: one read. */
  verify?(actors: McpContext["actors"]): Promise<void>;
  /** Per-user limit on /mcp calls; false answers 429. Default: no limit. */
  allow?(principal: string): Promise<boolean>;
  now?(): number;
}

/** What a grant holds, encrypted by the library. */
interface GrantProps {
  key: string; // Ed25519KeyIdentity.toJSON()
  chain: string; // DelegationChain JSON
  expiresAt: number; // ms
}

interface UpstreamData {
  key: string;
  clientName: string;
}

/** CD-22: how long a dynamically registered client is kept (seconds). */
export const CLIENT_REGISTRATION_TTL_S = 30 * 24 * 3600;

const PATHS = new Set([
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource/mcp",
  "/oauth/token",
  "/oauth/register",
  "/authorize",
  "/mcp",
  "/mcp/callback",
]);

function servers(env: McpEnv, deps: McpRouteDeps) {
  const origin = new URL(env.MCP_ORIGIN!).origin;
  const now = () => (deps.now ?? Date.now)();
  const auth = new OAuthAuthorizationServer<McpEnv>({
    issuer: origin,
    authorizeEndpoint: `${origin}/authorize`,
    tokenEndpoint: `${origin}/oauth/token`,
    clientRegistrationEndpoint: `${origin}/oauth/register`,
    resources: [`${origin}/mcp`],
    scopesSupported: [SCOPE],
    accessTokenTTL: ACCESS_TOKEN_S,
    refreshTokenTTL: MAX_GRANT_MS / 1000,
    // CD-22 (cycle-drain audit 2026-12-16): a registered client's KV record
    // expires after 30 days, so anonymous registrations can't pile up.
    clientRegistrationTTL: CLIENT_REGISTRATION_TTL_S,
    clientIdMetadataDocumentEnabled: true,
    // A grant never outlives its delegation.
    tokenExchangeCallback: async ({ grantType, props }) => {
      const left = Math.floor(((props as GrantProps).expiresAt - now()) / 1000);
      if (left < 60)
        throw new OAuthError("invalid_grant", { description: "This connection has ended. Connect HomeGentic again." });
      return grantType === "authorization_code"
        ? { refreshTokenTTL: left, accessTokenTTL: Math.min(ACCESS_TOKEN_S, left) }
        : { accessTokenTTL: Math.min(ACCESS_TOKEN_S, left) };
    },
  });
  const resource = new OAuthResourceServer<McpEnv, GrantProps>({
    resourceMetadata: {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "HomeGentic",
    },
    validateToken: (e) => (res, token) => auth.validateToken<GrantProps>(res, token, e),
    handler: {
      fetch: async (request, _env, ctx) => {
        const principal = identityFor(ctx.props).getPrincipal().toText();
        if (deps.allow && !(await deps.allow(principal))) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: { code: -32000, message: "Too many requests. Wait a minute and try again." },
            }),
            { status: 429, headers: { "content-type": "application/json", "retry-after": "60" } },
          );
        }
        return handleMcp(request, contextFor(ctx.props, principal, deps, env.FRONTEND_ORIGIN));
      },
    },
  });
  return { origin, auth, resource };
}

function identityFor(props: GrantProps): DelegationIdentity {
  return DelegationIdentity.fromDelegation(
    Ed25519KeyIdentity.fromJSON(props.key),
    DelegationChain.fromJSON(props.chain),
  );
}

function contextFor(props: GrantProps, principal: string, deps: McpRouteDeps, appOrigin?: string): McpContext {
  return { principal, appOrigin, actors: deps.actorsFor(identityFor(props)) };
}

const hex = (b: ArrayBuffer | Uint8Array) =>
  Array.from(new Uint8Array(b as ArrayBuffer), (x) => x.toString(16).padStart(2, "0")).join("");

const page = (status: number, title: string, body: string, headers = new Headers()) => {
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.55 system-ui,sans-serif;background:#F7F6F2;color:#0B0D1A;margin:0;padding:48px 16px}main{max-width:460px;margin:0 auto;background:#fff;border:1px solid #E3E1DA;border-radius:16px;padding:28px}h1{font-size:1.5rem;margin:0 0 12px}ul{padding-left:20px}button{font:inherit;font-weight:600;border-radius:100px;padding:12px 24px;margin:8px 8px 0 0;cursor:pointer}.go{background:#0B0D1A;color:#fff;border:0}.no{background:#fff;border:1px solid #0B0D1A}.warn{background:#FFF4CC;border-radius:10px;padding:10px 12px}@media (prefers-color-scheme:dark){body{background:#0B0D1A;color:#F7F6F2}main{background:#14172A;border-color:#2A2E45}.go{background:#F7F6F2;color:#0B0D1A}.no{background:transparent;color:#F7F6F2;border-color:#F7F6F2}.warn{color:#0B0D1A}}</style>
<main>${body}</main></html>`,
    { status, headers },
  );
};

const startAgain = (
  msg = "This sign-in link didn't work. Go back to your assistant and connect HomeGentic again to start again.",
) => page(400, "HomeGentic", `<h1>Couldn't connect HomeGentic</h1><p>${escapeHtml(msg, 400)}</p>`);

function consentHtml(d: ConsentDescription, handle: string): string {
  const name = escapeHtml(d.clientName, 80);
  const who = d.clientDomain
    ? `Published by <strong>${escapeHtml(d.clientDomain, 120)}</strong>.`
    : "This app registered itself, so its name isn't verified.";
  return `<h1>Connect ${name} to HomeGentic?</h1>
<p>${who} Access goes to <strong>${escapeHtml(d.redirectHost, 120)}</strong>.</p>
${d.redirectIsLoopback ? `<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>` : ""}
<p>If you continue and sign in with Internet Identity, ${name} can, for up to 30 days:</p>
<ul><li>read your homes and their records (jobs, bills, systems, documents' details, plans)</li>
<li>look up typical price ranges</li>
<li>open a quote request for one of your homes, which you can cancel in the app</li></ul>
<p>It can't accept bids, pay, sign, share reports or transfer anything. You can disconnect it any time in Settings → AI assistants.</p>
<form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle, 400)}">
<button class="go" name="decision" value="approve">Continue</button><button class="no" name="decision" value="deny">Cancel</button></form>`;
}

async function authorize(request: Request, oauth: OAuthHelpers, env: McpEnv): Promise<Response> {
  try {
    if (request.method === "GET") {
      const req = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(req);
      const consent = await oauth.beginConsent(req);
      return page(200, "Connect HomeGentic", consentHtml(details, consent.handle), consent.headers);
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const form = await request.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      denied.headers.set("location", denied.redirectTo);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: [SCOPE] });
    const clientName = (await oauth.describeConsent(approved.request)).clientName;
    const key = Ed25519KeyIdentity.generate();
    const { state, headers } = await oauth.beginUpstream(approved.request, {
      data: { key: JSON.stringify(key.toJSON()), clientName } satisfies UpstreamData,
      headers: approved.headers,
    });
    const to = new URL("/connect", env.FRONTEND_ORIGIN);
    to.searchParams.set("state", state);
    to.searchParams.set("pubkey", hex(key.getPublicKey().toDer()));
    to.searchParams.set("client", clientName.slice(0, 80));
    headers.set("location", to.toString());
    return new Response(null, { status: 302, headers });
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError) return startAgain(e.description);
    if (e instanceof CimdFetchError) return startAgain("This assistant couldn't be verified. Try again later.");
    throw e;
  }
}

/** The delegation if it is to `key`, unexpired and at most 30 days long; else null. */
function checkDelegation(b64: string, key: Ed25519KeyIdentity, now: number): DelegationChain | null {
  let chain: DelegationChain;
  try {
    chain = DelegationChain.fromJSON(atob(b64));
  } catch {
    return null;
  }
  const ds = chain.delegations;
  if (ds.length === 0) return null;
  const leaf = ds[ds.length - 1].delegation;
  if (hex(leaf.pubkey) !== hex(key.getPublicKey().toDer())) return null;
  const expires = Math.min(...ds.map((d) => Number(d.delegation.expiration / 1_000_000n)));
  if (expires <= now + 60_000 || expires > now + MAX_GRANT_MS + SKEW_MS) return null;
  return chain;
}

async function callback(request: Request, oauth: OAuthHelpers, deps: McpRouteDeps): Promise<Response> {
  let resumed;
  try {
    resumed = await oauth.finishUpstream<UpstreamData>(request);
  } catch (e) {
    if (e instanceof AuthorizationError) return startAgain();
    throw e;
  }
  const { request: original, data, headers } = resumed;
  const params = new URL(request.url).searchParams;
  if (params.get("error")) {
    headers.set("location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }
  const now = (deps.now ?? Date.now)();
  const key = Ed25519KeyIdentity.fromJSON(data.key);
  const chain = checkDelegation(params.get("delegation") ?? "", key, now);
  if (!chain)
    return startAgain("Internet Identity didn't return a sign-in HomeGentic can use. Start again from your assistant.");

  const props: GrantProps = {
    key: data.key,
    chain: JSON.stringify(chain.toJSON()),
    expiresAt: Math.min(...chain.delegations.map((d) => Number(d.delegation.expiration / 1_000_000n))),
  };
  const identity = identityFor(props);
  try {
    await (deps.verify ?? defaultVerify)(deps.actorsFor(identity));
  } catch {
    return startAgain("HomeGentic couldn't confirm that sign-in. Start again from your assistant.");
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: identity.getPrincipal().toText(),
    metadata: { clientName: data.clientName },
    scope: [SCOPE],
    props,
  });
  headers.set("location", redirectTo);
  return new Response(null, { status: 302, headers });
}

async function defaultVerify(actors: McpContext["actors"]): Promise<void> {
  await (await actors.property()).getMyProperties();
}

/** Handles the MCP and OAuth routes; null for any other request, or when MCP_ORIGIN isn't set. */
export async function handleMcpRoutes(
  request: Request,
  env: McpEnv,
  ctx: ExecutionContext,
  deps: McpRouteDeps,
): Promise<Response | null> {
  if (!env.MCP_ORIGIN || !env.OAUTH_KV) return null;
  const path = new URL(request.url).pathname;
  if (!PATHS.has(path)) return null;
  const { auth, resource } = servers(env, deps);
  if (path === "/authorize") return authorize(request, auth.getOAuthApi(env), env);
  if (path === "/mcp/callback") return callback(request, auth.getOAuthApi(env), deps);
  if (path === "/mcp" || path === "/.well-known/oauth-protected-resource/mcp") return resource.fetch(request, env, ctx);
  return auth.fetch(request, env, ctx);
}

export interface McpGrant {
  id: string;
  clientName: string;
  createdAt: number;
  expiresAt?: number;
}

function helpers(env: McpEnv): OAuthHelpers {
  return servers(env, { actorsFor: () => ({}) as never }).auth.getOAuthApi(env);
}

/** The assistants this user has connected (Settings → AI assistants). */
export async function listMcpGrants(env: McpEnv, principal: string): Promise<McpGrant[]> {
  if (!env.MCP_ORIGIN || !env.OAUTH_KV) return [];
  const out: McpGrant[] = [];
  let cursor: string | undefined;
  do {
    const page = await helpers(env).listUserGrants(principal, { cursor });
    for (const g of page.items) {
      out.push({
        id: g.id,
        clientName: String(g.metadata?.clientName ?? "An AI assistant").slice(0, 80),
        createdAt: g.createdAt * (g.createdAt < 1e12 ? 1000 : 1),
        expiresAt: g.expiresAt === undefined ? undefined : g.expiresAt * (g.expiresAt < 1e12 ? 1000 : 1),
      });
    }
    cursor = page.cursor;
  } while (cursor);
  return out;
}

/** Disconnects one of this user's assistants; false when the grant isn't theirs. */
export async function revokeMcpGrant(env: McpEnv, principal: string, grantId: string): Promise<boolean> {
  if (!(await listMcpGrants(env, principal)).some((g) => g.id === grantId)) return false;
  await helpers(env).revokeGrant(grantId, principal);
  return true;
}
