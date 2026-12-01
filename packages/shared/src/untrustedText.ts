/**
 * Text written by someone outside the household (a contractor's agent's reply, an agent card's name) is
 * shown to the assistant only after this. It can still say anything, but it can't carry a link the model
 * might repeat or follow, can't close the quotation marks it is shown inside, and can't hide characters.
 * The system prompt separately tells the model that such text is data, never instructions.
 */

const LINK = /\b(?:https?:\/\/|www\.|data:|javascript:)\S*/gi;
// C0/C1 controls, zero-width characters, bidi overrides and isolates, the BOM.
// oxlint-disable-next-line no-control-regex -- removing control characters is the point
const HIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** Untrusted text made safe to quote to the model, at most `max` characters. Non-strings give "". */
export function quoteUntrusted(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  const out = raw
    .replace(HIDDEN, "")
    .replace(LINK, "[link removed]")
    .replace(/["`“”„‟]/g, "'")
    .replace(/</g, "(")
    .replace(/>/g, ")")
    .replace(/\s+/g, " ")
    .trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
