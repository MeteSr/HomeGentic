import { lazyActor } from "./lazyActor";
import { idlFactory } from "@homegentic/shared/declarations/auth";
import type { _SERVICE as AuthCanister } from "@homegentic/shared/types/auth";
import { canisterError, variant, unwrap } from "./candid";
import type * as AuthTypes from "@homegentic/shared/types/auth";
export { idlFactory };

function getCanisterId() { return (process.env as any).AUTH_CANISTER_ID || ""; }

export type UserRole = "Homeowner" | "Contractor" | "Realtor" | "Builder";

/** The off-chain services, besides the voice Worker, that take a sign-in token of their own. */
export type ServiceAudience = "notifications" | "iotGateway";

export interface UserProfile {
  principal:          string;
  role:               UserRole;
  email:              string;
  phone:              string;
  createdAt:          bigint;
  updatedAt:          bigint;
  isActive:           boolean;
  lastLoggedIn:       number | null;  // ms timestamp of previous login; null on first login
  onboardingComplete: boolean;
}

export interface RegisterArgs {
  role: UserRole;
  email: string;
  phone: string;
}


const getActor = lazyActor<AuthCanister>(idlFactory, getCanisterId);

const VALID_ROLES = new Set<string>(["Homeowner", "Contractor", "Realtor", "Builder"]);

function fromProfile(raw: AuthTypes.UserProfile): UserProfile {
  const roleKey = Object.keys(raw.role)[0];
  if (!VALID_ROLES.has(roleKey)) throw new Error(`Unknown user role from canister: "${roleKey}"`);
  return {
    principal:    raw.principal.toText(),
    role:         roleKey as UserRole,
    email:        raw.email,
    phone:        raw.phone,
    createdAt:    raw.createdAt,
    updatedAt:    raw.updatedAt,
    isActive:     raw.isActive,
    lastLoggedIn:       raw.lastLoggedIn[0] != null
      ? Number(raw.lastLoggedIn[0]) / 1_000_000
      : null,
    onboardingComplete: raw.onboardingComplete?.[0] === true,
  };
}

function unwrapProfile(result: { ok: Parameters<typeof fromProfile>[0] } | { err: object }): UserProfile {
  return fromProfile(unwrap(result));
}

export const authService = {
  async register(args: RegisterArgs): Promise<UserProfile> {
    if (typeof window !== "undefined" && (window as any).__e2e_register_error) {
      const code = (window as any).__e2e_register_error as string;
      throw new Error(code === "USERNAME_TAKEN" ? "This email is already taken." : code);
    }
    const a = await getActor();
    const result = await a.register({
      role: variant(args.role),
      email: args.email,
      phone: args.phone,
    });
    return unwrapProfile(result);
  },

  async getProfile(): Promise<UserProfile> {
    const a = await getActor();
    const result = await a.getProfile();
    return unwrapProfile(result);
  },

  async updateProfile(args: { email: string; phone: string }): Promise<UserProfile> {
    const a = await getActor();
    const result = await a.updateProfile(args);
    return unwrapProfile(result);
  },

  async recordLogin(): Promise<void> {
    const a = await getActor();
    await a.recordLogin();
  },

  async completeOnboarding(): Promise<void> {
    if (!getCanisterId()) return;
    const a = await getActor();
    await a.completeOnboarding();
  },

  async hasRole(role: UserRole): Promise<boolean> {
    const a = await getActor();
    return a.hasRole(variant(role));
  },

  /**
   * Mint a voice-agent session token for the current user. The IC
   * authenticates this call, so the token proves to the voice Worker which
   * principal is calling. Valid 24 h; issuing again replaces the old token.
   */
  async issueAgentSession(): Promise<{ token: string; expiresAtMs: number }> {
    const a = await getActor();
    const result = await a.issueAgentSession();
    if ("ok" in result) {
      return { token: result.ok.token, expiresAtMs: Number(result.ok.expiresAt / 1_000_000n) };
    }
    throw canisterError(result.err);
  },

  /** A token for one off-chain service (notification relay or IoT gateway), refused everywhere else. */
  async issueServiceSession(audience: ServiceAudience): Promise<{ token: string; expiresAtMs: number }> {
    const a = await getActor();
    const result = await a.issueServiceSession(variant<AuthTypes.ServiceAudience>(audience));
    if ("ok" in result) {
      return { token: result.ok.token, expiresAtMs: Number(result.ok.expiresAt / 1_000_000n) };
    }
    throw canisterError(result.err);
  },

  async revokeAgentSession(): Promise<void> {
    if (!getCanisterId()) return;
    const a = await getActor();
    await a.revokeAgentSession();
  },

  /** Principal (text) owning a live session token, or null. Used by tests; the Worker calls the canister directly. */
  async resolveAgentSession(token: string): Promise<string | null> {
    const a = await getActor();
    const r = await a.resolveAgentSession(token);
    return r.length ? r[0].toText() : null;
  },

  reset() {
    getActor.reset();
  },
};
