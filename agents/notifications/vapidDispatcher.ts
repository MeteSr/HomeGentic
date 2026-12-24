import webpush from "web-push";
import { REQUEST_TIMEOUT_MS } from "./deadline";
import { getSubscriptionsForPrincipal, removeSubscription } from "./vapidStore";
import type { PushPayload } from "./types";

export async function dispatchWebPush(principal: string, payload: PushPayload): Promise<void> {
  const subs = getSubscriptionsForPrincipal(principal);
  if (subs.length === 0) return;

  const notification = JSON.stringify({ title: payload.title, body: payload.body, route: payload.route });
  const options = { TTL: 86_400, timeout: REQUEST_TIMEOUT_MS };

  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, notification, options);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number }).statusCode;
        // 404 and 410 both mean the browser dropped this subscription (RFC 8030).
        if (statusCode === 404 || statusCode === 410) {
          console.warn(`[vapid] evicting stale subscription ${sub.endpoint.slice(0, 40)}…`);
          removeSubscription(sub.endpoint);
        } else {
          console.error("[vapid] push failed for", sub.endpoint.slice(0, 40), "…:", err);
        }
      }
    })
  );
}
