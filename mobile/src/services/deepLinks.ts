/**
 * Where an incoming link or notification tap should go.
 *
 * Routes come from the notification relay (agents/notifications/events.ts):
 * jobs/<id>, quotes/<id>, leads, leads/<id>, my-listing/<propertyId>,
 * property, guide/<propertyId>, systems/<propertyId> and
 * review/<contractor>/<jobId>. Most open a screen in the app (App.tsx maps the
 * paths); a contractor review is written on the web, so that one opens the
 * web page. Keep in step with agents/notifications/links.ts.
 */
export const APP_SCHEME = "homegentic://";

/**
 * Universal links (iOS) / verified App Links (Android): these web paths open
 * the app when it's installed. They must match app.json (associatedDomains,
 * the https intent filter) and the files the web build serves under
 * /.well-known (frontend/scripts/appLinks.mjs).
 */
export const UNIVERSAL_LINK_ORIGIN = "https://homegentic.app";
export const UNIVERSAL_LINK_PATHS = ["/dashboard", "/people", "/report/*", "/my-listing/*", "/mobile-auth/return"] as const;

/** Where a sign-in comes back to; see signInReturnUri in auth/authUtils.ts. */
export const AUTH_RETURN_LINK = `${UNIVERSAL_LINK_ORIGIN}/mobile-auth/return`;
export const AUTH_RETURN_SCHEME = `${APP_SCHEME}auth`;

/** Sign-in callbacks arrive as links too, but aren't navigation. */
export function isAuthCallback(url: string): boolean {
  return url.startsWith(AUTH_RETURN_LINK) || url.startsWith(AUTH_RETURN_SCHEME);
}

export type LinkTarget =
  | { kind: "app"; url: string }
  | { kind: "web"; path: string };

const APP_ROUTES = [/^jobs(\/[^/]+)?$/, /^quotes\/[^/]+$/, /^leads(\/[^/]+)?$/, /^my-listing\/[^/]+$/, /^report(\/[^/]+)?$/, /^plan$/, /^people$/, /^dashboard$/, /^property$/, /^guide\/[^/]+$/];

/** Maps a notification route to an app URL or a web path; null when there's nothing to open. */
export function targetForRoute(route: string | null | undefined): LinkTarget | null {
  const r = (route ?? "").trim().replace(/^\/+/, "");
  if (!r) return null;
  if (r.startsWith("review/")) {
    const [contractor, jobId = ""] = r.slice("review/".length).split("/");
    if (!contractor) return null;
    return { kind: "web", path: `/contractor/${encodeURIComponent(contractor)}?review=${encodeURIComponent(jobId)}#review` };
  }
  // System install years are set on the web.
  if (/^systems\/[^/]+$/.test(r)) return { kind: "web", path: `/properties/${encodeURIComponent(r.slice("systems/".length))}/systems` };
  if (APP_ROUTES.some((re) => re.test(r))) return { kind: "app", url: `${APP_SCHEME}${r}` };
  return null;
}
