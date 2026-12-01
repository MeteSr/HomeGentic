/**
 * In-chat screens for the HomeGentic app in ChatGPT and Claude (MCP Apps, extension io.modelcontextprotocol/ui,
 * spec 2026-01-26). Each screen is one self-contained HTML document served as a ui:// resource; the chat
 * client shows it in a sandboxed frame and hands it the tool's result over postMessage JSON-RPC.
 *
 * Rules the screens keep:
 *  - No network: no scripts, styles, fonts or images by URL, and an empty CSP allowlist. They draw only the
 *    tool result the host hands them, so they need no sign-in of their own and can leak nothing.
 *  - Record text was typed by people (owners, contractors), so it is only ever set as textContent.
 *  - Links go out through the host (ui/open-link, or ChatGPT's openExternal), https only.
 *  - The host's theme and style variables win; HomeGentic's palette is the fallback.
 */

export const MCP_APP_MIME = "text/html;profile=mcp-app";
export const MCP_APPS_PROTOCOL = "2026-01-26";

export interface McpApp {
  uri: string;
  name: string;
  title: string;
  description: string;
  html: string;
}

export interface ToolUi {
  resourceUri: string;
  /** Short status the chat client shows while the tool runs, and after (ChatGPT). */
  invoking: string;
  invoked: string;
}

/** What tools/list carries for a tool with a screen: the standard key plus the older ones clients still read. */
export function toolUiMeta(ui: ToolUi): Record<string, unknown> {
  return {
    ui: { resourceUri: ui.resourceUri, visibility: ["model", "app"] },
    "ui/resourceUri": ui.resourceUri,
    "openai/outputTemplate": ui.resourceUri,
    "openai/toolInvocation/invoking": ui.invoking,
    "openai/toolInvocation/invoked": ui.invoked,
  };
}

/** What resources/read carries for every screen: no network at all, and a bordered card. */
export function appResourceMeta(app: McpApp): Record<string, unknown> {
  return {
    ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true },
    "openai/widgetCSP": { connect_domains: [], resource_domains: [] },
    "openai/widgetPrefersBorder": true,
    "openai/widgetDescription": app.description,
  };
}

// ── Shared look ───────────────────────────────────────────────────────────────

const STYLE = `
:root{--hg-ink:#0B0D1A;--hg-bg:#FFFFFF;--hg-soft:#F7F6F2;--hg-line:#E3E1DA;--hg-muted:#5B5F73;--hg-blue:#2B34FF;--hg-yel:#FFD23F;--hg-ok:#0F7B4A;color-scheme:light}
:root[data-theme="dark"]{--hg-ink:#F7F6F2;--hg-bg:#14172A;--hg-soft:#1C2036;--hg-line:#2A2E45;--hg-muted:#A9ADC2;--hg-blue:#8C93FF;--hg-ok:#5BD69A;color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent}
body{font-family:var(--font-sans,"Hanken Grotesk",system-ui,-apple-system,"Segoe UI",sans-serif);font-size:var(--font-text-sm-size,14px);line-height:1.5;color:var(--color-text-primary,var(--hg-ink))}
.card{padding:16px}
.eyebrow{font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--color-text-secondary,var(--hg-muted));margin:0 0 4px}
h1{font-size:var(--font-heading-sm-size,20px);line-height:1.25;margin:0;font-weight:var(--font-weight-bold,700);overflow-wrap:anywhere}
h2{font-size:13px;margin:16px 0 6px;font-weight:var(--font-weight-semibold,600)}
.muted{color:var(--color-text-secondary,var(--hg-muted));margin:2px 0 0}
.error{color:var(--color-text-danger,#B42318);margin:0}
.stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:14px}
.stat{background:var(--color-background-secondary,var(--hg-soft));border-radius:var(--border-radius-md,10px);padding:10px 12px}
.stat b{display:block;font-size:18px;line-height:1.2}
.stat span{font-size:12px;color:var(--color-text-secondary,var(--hg-muted))}
ul{list-style:none;margin:0;padding:0}
li{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--color-border-tertiary,var(--hg-line))}
li:first-child{border-top:0}
li .what{min-width:0;overflow-wrap:anywhere}
li .amt{white-space:nowrap;font-variant-numeric:tabular-nums}
.small{font-size:12px;color:var(--color-text-secondary,var(--hg-muted))}
.badge{display:inline-block;font-size:11px;font-weight:600;border-radius:100px;padding:1px 8px;margin-left:6px;background:var(--hg-yel);color:#0B0D1A;vertical-align:1px}
dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:14px 0 0}
dt{color:var(--color-text-secondary,var(--hg-muted))}
dd{margin:0;overflow-wrap:anywhere}
blockquote{margin:12px 0 0;padding:10px 12px;border-left:3px solid var(--hg-blue);background:var(--color-background-secondary,var(--hg-soft));border-radius:0 var(--border-radius-md,10px) var(--border-radius-md,10px) 0;white-space:pre-wrap;overflow-wrap:anywhere}
button.open{margin-top:16px;font:inherit;font-weight:600;border:0;border-radius:var(--border-radius-full,100px);padding:9px 18px;cursor:pointer;background:var(--color-background-inverse,var(--hg-ink));color:var(--color-text-inverse,var(--hg-bg))}
button.open:focus-visible{outline:2px solid var(--hg-blue);outline-offset:2px}
`;

/**
 * The host bridge every screen shares. RENDER (the screen's own draw function) is called with the tool's
 * structuredContent and a few helpers. Plain ES5 so any webview runs it.
 */
const RUNTIME = String.raw`(function () {
  var host = window.parent, nextId = 1, pending = {};
  var root = document.getElementById("root");
  function send(m) { m.jsonrpc = "2.0"; host.postMessage(m, "*"); }
  function request(method, params, cb) { var id = nextId++; if (cb) pending[id] = cb; send({ id: id, method: method, params: params }); }
  function notify(method, params) { send({ method: method, params: params || {} }); }
  function applyContext(c) {
    if (!c) return;
    if (c.theme === "dark" || c.theme === "light") document.documentElement.setAttribute("data-theme", c.theme);
    var v = c.styles && c.styles.variables;
    if (v) for (var k in v) {
      if (/^--[A-Za-z0-9-]+$/.test(k) && typeof v[k] === "string") document.documentElement.style.setProperty(k, v[k]);
    }
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  var MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  function usd(cents) { return "$" + Math.round((Number(cents) || 0) / 100).toLocaleString("en-US"); }
  function day(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
    return m ? MONTHS[Number(m[2]) - 1] + " " + Number(m[3]) + ", " + m[1] : String(d || "");
  }
  function period(p) {
    var m = /^(\d{4})-(\d{2})$/.exec(String(p || ""));
    return m ? MONTHS[Number(m[2]) - 1] + " " + m[1] : String(p || "");
  }
  function openButton(url) {
    if (typeof url !== "string" || !/^https:\/\/[^\s"<>]+$/.test(url)) return null;
    var b = el("button", "open", "Open in HomeGentic");
    b.type = "button";
    b.addEventListener("click", function () {
      if (window.openai && typeof window.openai.openExternal === "function") window.openai.openExternal({ href: url });
      else request("ui/open-link", { url: url });
    });
    return b;
  }
  function textOf(r) {
    return (r && r.content || []).filter(function (b) { return b && b.type === "text"; })
      .map(function (b) { return b.text; }).join("\n");
  }
  function size() {
    // The content's own height: the document's scrollHeight never drops below the frame it sits in.
    var h = Math.ceil(root.getBoundingClientRect().height || 0);
    notify("ui/notifications/size-changed", { height: h });
  }
  var h = { el: el, usd: usd, day: day, period: period, openButton: openButton };
  function show(result) {
    root.textContent = "";
    var card = el("div", "card");
    root.appendChild(card);
    if (result && result.isError) card.appendChild(el("p", "error", textOf(result) || "Something went wrong."));
    else if (result && result.structuredContent) RENDER(card, result.structuredContent, h);
    else card.appendChild(el("p", "muted", textOf(result)));
    size();
  }
  window.addEventListener("message", function (e) {
    if (e.source !== host) return;
    var m = e.data;
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined && m.id !== undefined) {
      var cb = pending[m.id];
      delete pending[m.id];
      if (cb && m.result) cb(m.result);
      return;
    }
    if (m.method === "ui/notifications/tool-result") show(m.params);
    else if (m.method === "ui/notifications/host-context-changed") applyContext(m.params);
    else if ((m.method === "ui/resource-teardown" || m.method === "ping") && m.id !== undefined) send({ id: m.id, result: {} });
  });
  request("ui/initialize", { appInfo: { name: APP_NAME, version: "1.0.0" }, appCapabilities: {}, protocolVersion: PROTOCOL },
    function (r) { applyContext(r.hostContext); notify("ui/notifications/initialized"); });
  // ChatGPT's own bridge, for hosts that hand the result over as window.openai.toolOutput.
  if (window.openai) {
    applyContext({ theme: window.openai.theme });
    if (window.openai.toolOutput) show({ structuredContent: window.openai.toolOutput });
    window.addEventListener("openai:set_globals", function (ev) {
      var g = ev && ev.detail && ev.detail.globals;
      if (!g) return;
      if (g.theme) applyContext({ theme: g.theme });
      if (g.toolOutput) show({ structuredContent: g.toolOutput });
    });
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(size).observe(document.body);
})();`;

function page(name: string, title: string, render: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>${STYLE}</style></head>
<body><div id="root" aria-live="polite"></div>
<script>var APP_NAME = ${JSON.stringify(name)}, PROTOCOL = ${JSON.stringify(MCP_APPS_PROTOCOL)};
${render}
${RUNTIME}</script></body></html>`;
}

// ── Screens ───────────────────────────────────────────────────────────────────

const HOME_SUMMARY = String.raw`function RENDER(card, d, h) {
  var home = d.home || {};
  card.appendChild(h.el("p", "eyebrow", "HomeGentic · Home summary"));
  card.appendChild(h.el("h1", null, home.address));
  var where = [home.city && home.state ? home.city + ", " + home.state + " " + (home.zipCode || "") : null,
    home.yearBuilt ? "Built " + home.yearBuilt : null].filter(Boolean).join(" · ");
  card.appendChild(h.el("p", "muted", where));

  var jobs = d.jobs;
  if (jobs) {
    var stats = h.el("div", "stats");
    [[jobs.count, "Jobs recorded"], [jobs.verified, "Signed by both"], [h.usd(jobs.spentCents), "Spent"]].forEach(function (s) {
      var box = h.el("div", "stat");
      box.appendChild(h.el("b", null, s[0]));
      box.appendChild(h.el("span", null, s[1]));
      stats.appendChild(box);
    });
    card.appendChild(stats);
  }

  card.appendChild(h.el("h2", null, "Recent work"));
  if (d.recentJobs === null || d.recentJobs === undefined) card.appendChild(h.el("p", "muted", "Recent work couldn't be read just now."));
  else if (d.recentJobs.length === 0) card.appendChild(h.el("p", "muted", "No work recorded yet."));
  else {
    var ul = h.el("ul");
    d.recentJobs.forEach(function (j) {
      var li = h.el("li"), what = h.el("div", "what");
      var t = h.el("div", null, j.title);
      if (j.verified) t.appendChild(h.el("span", "badge", "Verified"));
      what.appendChild(t);
      what.appendChild(h.el("div", "small", [j.serviceType, h.day(j.completedDate), j.contractorName || "DIY"].filter(Boolean).join(" · ")));
      li.appendChild(what);
      li.appendChild(h.el("div", "amt", h.usd(j.amountCents)));
      ul.appendChild(li);
    });
    card.appendChild(ul);
  }

  card.appendChild(h.el("h2", null, "Planned"));
  if (d.plannedTasks === null || d.plannedTasks === undefined) card.appendChild(h.el("p", "muted", "Planned tasks couldn't be read just now."));
  else if (d.plannedTasks.length === 0) card.appendChild(h.el("p", "muted", "Nothing planned yet."));
  else {
    var pl = h.el("ul");
    d.plannedTasks.forEach(function (p) {
      var li = h.el("li"), what = h.el("div", "what");
      what.appendChild(h.el("div", null, p.task));
      what.appendChild(h.el("div", "small", [p.systemName, h.period(p.plannedPeriod)].filter(Boolean).join(" · ")));
      li.appendChild(what);
      if (p.estimatedCostCents !== null && p.estimatedCostCents !== undefined) li.appendChild(h.el("div", "amt", "~" + h.usd(p.estimatedCostCents)));
      pl.appendChild(li);
    });
    card.appendChild(pl);
  }
  var b = h.openButton(d.openUrl);
  if (b) card.appendChild(b);
}`;

const QUOTE_REQUEST = String.raw`function RENDER(card, d, h) {
  card.appendChild(h.el("p", "eyebrow", "HomeGentic · Quote request"));
  card.appendChild(h.el("h1", null, "Quote request open"));
  card.appendChild(h.el("p", "muted", d.address));
  var dl = h.el("dl");
  [["Work", d.serviceType], ["Urgency", d.urgency], ["Area", d.zipCode ? "ZIP " + d.zipCode : null], ["Request", d.requestId]]
    .forEach(function (r) {
      if (r[1] === null || r[1] === undefined || r[1] === "") return;
      dl.appendChild(h.el("dt", null, r[0]));
      dl.appendChild(h.el("dd", null, r[1]));
    });
  card.appendChild(dl);
  if (d.description) card.appendChild(h.el("blockquote", null, d.description));
  card.appendChild(h.el("p", "small",
    "Contractors who do this work near you can now send bids; they see the work, the description, the urgency and the ZIP code. " +
    "Compare and accept bids in HomeGentic. You can cancel the request there; nothing is booked or paid."));
  var b = h.openButton(d.openUrl);
  if (b) card.appendChild(b);
}`;

export const HOME_SUMMARY_URI = "ui://homegentic/home-summary.html";
export const QUOTE_REQUEST_URI = "ui://homegentic/quote-request.html";

export const MCP_APPS: McpApp[] = [
  {
    uri: HOME_SUMMARY_URI,
    name: "home-summary",
    title: "Home summary",
    description:
      "A card with one home's address, how many jobs are recorded and signed, what they cost, recent work and planned tasks.",
    html: page("homegentic-home-summary", "Home summary", HOME_SUMMARY),
  },
  {
    uri: QUOTE_REQUEST_URI,
    name: "quote-request",
    title: "Quote request",
    description:
      "A card showing a quote request just opened: the kind of work, urgency, ZIP code and description contractors will see.",
    html: page("homegentic-quote-request", "Quote request", QUOTE_REQUEST),
  },
];
