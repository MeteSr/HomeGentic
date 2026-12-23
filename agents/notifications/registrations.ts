/**
 * What the relay agrees to store and later send to (security audit 2026-12-23,
 * SA-1 and SA-4). Anyone with a free account can register, so a browser
 * subscription must point at a real push service, a device token must look like
 * one, and both have a size and a rate limit.
 */
import type { PushSubscription } from "web-push";
import type { Platform } from "./types";

/** The services browsers get their push endpoints from (Chrome and Edge on Android, Firefox, Edge on Windows, Safari). */
const PUSH_HOSTS = new Set(["fcm.googleapis.com", "android.googleapis.com", "jmt17.google.com"]);
const PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

const MAX_ENDPOINT_LENGTH = 1024;
/** p256dh is an uncompressed P-256 point, auth a 16-byte secret (RFC 8291). */
const P256DH_BYTES = 65;
const AUTH_BYTES = 16;

const DEVICE_TOKEN: Record<Platform, RegExp> = {
  ios: /^[0-9a-fA-F]{32,400}$/,
  android: /^[A-Za-z0-9_:.-]{20,1024}$/,
};

/** Registrations one user can make in an hour: each app start or browser opt-in is one. */
export const REGISTRATION_LIMIT = 30;
const HOUR_MS = 60 * 60_000;
const MAX_TRACKED = 20_000;

function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_ENDPOINT_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  return PUSH_HOSTS.has(url.hostname) || PUSH_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix));
}

function isKey(value: unknown, bytes: number): value is string {
  if (typeof value !== "string" || value.length > bytes * 2) return false;
  return /^[A-Za-z0-9_-]+={0,2}$/.test(value) && Buffer.from(value, "base64url").length === bytes;
}

/** The endpoint and keys of a subscription we can push to, and nothing else the caller sent. Null if it isn't one. */
export function normalizeSubscription(input: unknown): PushSubscription | null {
  if (typeof input !== "object" || input === null) return null;
  const { endpoint, keys } = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (!isPushEndpoint(endpoint) || !isKey(p256dh, P256DH_BYTES) || !isKey(auth, AUTH_BYTES)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

/** Whether `token` has the shape of an APNs (ios) or FCM (android) device token. */
export function isDeviceToken(token: unknown, platform: Platform): token is string {
  return typeof token === "string" && DEVICE_TOKEN[platform].test(token);
}

const registrations = new Map<string, number[]>();

/** Counts one registration by `principal`; false once they've used the hour's allowance. In memory, like the SMS caps. */
export function allowRegistration(principal: string, now = Date.now()): boolean {
  const recent = (registrations.get(principal) ?? []).filter((t) => now - t < HOUR_MS);
  if (recent.length >= REGISTRATION_LIMIT) return false;
  recent.push(now);
  // Most recently active last, so the oldest entry is the one dropped at the cap.
  registrations.delete(principal);
  registrations.set(principal, recent);
  if (registrations.size > MAX_TRACKED) registrations.delete(registrations.keys().next().value!);
  return true;
}
