/**
 * Connecting an AI assistant (Claude, ChatGPT) to HomeGentic (/connect).
 *
 * The assistant's sign-in goes through the voice Worker's OAuth server (agents/voice/src/mcp/oauth.ts).
 * After the person approves there, the Worker sends them here with the public half of a key it made for
 * this grant. This page asks Internet Identity for a delegation to that key, from this origin so the
 * principal is the one the person has on the web, and hands the chain back to the Worker's own
 * /mcp/callback. The callback target is fixed: a URL parameter can't send a delegation anywhere else.
 */
import type { DelegationChain } from "@icp-sdk/core/identity";
import { voiceAgentFetch } from "./voiceAgentHeaders";

const VOICE_URL = (import.meta as any).env?.VITE_VOICE_AGENT_URL ?? "http://localhost:8787";

/** 30 days, Internet Identity's cap and the longest grant the Worker accepts. */
export const CONNECT_TTL_NS = BigInt(30 * 24 * 3600) * 1_000_000_000n;

const ED25519_DER_PREFIX = "302a300506032b6570032100";
const MAX_CLIENT_NAME = 80;

export interface ConnectRequest {
  state: string;
  /** DER-encoded Ed25519 public key the Worker made for this grant. */
  publicKeyDer: Uint8Array;
  /** The assistant's name as it registered itself (shown, never trusted). */
  client: string;
}

/** Reads ?state&pubkey=<hex DER>&client; null when anything is missing or malformed. */
export function parseConnectRequest(search: string): ConnectRequest | null {
  const params = new URLSearchParams(search);
  const state = params.get("state") ?? "";
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(state)) return null;
  const hex = (params.get("pubkey") ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{88}$/.test(hex) || !hex.startsWith(ED25519_DER_PREFIX)) return null;
  const publicKeyDer = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
  const client = (params.get("client") ?? "").trim().slice(0, MAX_CLIENT_NAME) || "An AI assistant";
  return { state, publicKeyDer, client };
}

function callback(params: Record<string, string>): string {
  const url = new URL("/mcp/callback", VOICE_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

/** Where the chain goes: the Worker's /mcp/callback, as base64 of DelegationChain.toJSON(). */
export function connectCallbackUrl(chain: Pick<DelegationChain, "toJSON">, state: string): string {
  return callback({ state, delegation: btoa(JSON.stringify(chain.toJSON())) });
}

/** Where a cancel goes: the Worker tells the assistant access was denied. */
export function connectErrorUrl(state: string): string {
  return callback({ state, error: "access_denied" });
}

export interface ConnectedAssistant {
  id: string;
  clientName: string;
  createdAt: number;
  expiresAt?: number;
}

/** The signed-in person's connected assistants. */
export async function listConnectedAssistants(): Promise<ConnectedAssistant[]> {
  const res = await voiceAgentFetch(`${VOICE_URL}/api/mcp/grants`);
  if (!res.ok) throw new Error(`Couldn't load connected assistants (${res.status})`);
  const body = (await res.json()) as { grants?: ConnectedAssistant[] };
  return body.grants ?? [];
}

/** Disconnects one: its tokens stop working at once. */
export async function disconnectAssistant(id: string): Promise<void> {
  const res = await voiceAgentFetch(`${VOICE_URL}/api/mcp/grants/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`Couldn't disconnect (${res.status})`);
}
