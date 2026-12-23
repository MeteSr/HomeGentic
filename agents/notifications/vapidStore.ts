import type { PushSubscription } from "web-push";
import { loadSection, saveSection } from "./persist";
import { normalizeSubscription } from "./registrations";

// principal → list of browser push subscriptions

/** L-5 (2026-10-28 audit): browsers kept per principal; the oldest is dropped past it. */
export const MAX_SUBSCRIPTIONS_PER_PRINCIPAL = 10;

/** Saved subscriptions, without any that wouldn't be accepted today (SA-1). */
function loadRegistry(): Map<string, PushSubscription[]> {
  const loaded = new Map<string, PushSubscription[]>();
  for (const [principal, subs] of Object.entries(loadSection<Record<string, unknown>>("subscriptions", {}))) {
    const valid = (Array.isArray(subs) ? subs : []).map(normalizeSubscription).filter((s) => s !== null);
    if (valid.length > 0) loaded.set(principal, valid);
  }
  return loaded;
}

const registry = loadRegistry();

function save(): void {
  saveSection("subscriptions", Object.fromEntries(registry));
}

export function registerSubscription(principal: string, subscription: PushSubscription): void {
  const newest = registry.get(principal)?.at(-1);
  if (
    newest?.endpoint === subscription.endpoint &&
    newest.keys.p256dh === subscription.keys.p256dh &&
    newest.keys.auth === subscription.keys.auth
  ) {
    return; // nothing to change, so nothing to write
  }
  // One browser endpoint, one user (see store.ts registerToken).
  for (const [other, subs] of registry.entries()) {
    if (other === principal) continue;
    const kept = subs.filter((s) => s.endpoint !== subscription.endpoint);
    if (kept.length === subs.length) continue;
    if (kept.length === 0) registry.delete(other); else registry.set(other, kept);
  }
  // Most recently registered last, so the cap drops the stalest browser.
  const existing = (registry.get(principal) ?? []).filter((s) => s.endpoint !== subscription.endpoint);
  existing.push(subscription);
  while (existing.length > MAX_SUBSCRIPTIONS_PER_PRINCIPAL) existing.shift();
  registry.set(principal, existing);
  save();
}

export function getSubscriptionsForPrincipal(principal: string): PushSubscription[] {
  return registry.get(principal) ?? [];
}

export function findSubscription(endpoint: string): PushSubscription | undefined {
  for (const subs of registry.values()) {
    const hit = subs.find((s) => s.endpoint === endpoint);
    if (hit) return hit;
  }
  return undefined;
}

export function removeSubscription(endpoint: string): void {
  let changed = false;
  for (const [principal, subs] of registry.entries()) {
    const filtered = subs.filter((s) => s.endpoint !== endpoint);
    if (filtered.length === subs.length) continue;
    changed = true;
    if (filtered.length === 0) {
      registry.delete(principal);
    } else {
      registry.set(principal, filtered);
    }
  }
  if (changed) save();
}

/** Account deletion: drop every browser subscription registered to `principal`. */
export function forgetPrincipalSubscriptions(principal: string): void {
  if (registry.delete(principal)) save();
}
