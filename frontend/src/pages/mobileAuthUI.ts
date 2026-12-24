/** The card both phone sign-in pages use (MobileAuthPage, MobileAuthReturnPage). */
import { V2_COLORS, V2_FONTS } from "@/theme";

export const mobileAuthUI = {
  page: {
    minHeight: "100vh",
    background: V2_COLORS.page,
    display: "flex",
    flexDirection: "column" as const,
    alignItems: "center",
    justifyContent: "center",
    padding: "3rem 1.25rem",
    fontFamily: V2_FONTS.body,
  },
  card: {
    background: V2_COLORS.paper,
    border: `1px solid ${V2_COLORS.border}`,
    maxWidth: 440,
    width: "100%",
    padding: "2.5rem 2rem",
    textAlign: "center" as const,
    borderRadius: 16,
  },
  h1: {
    fontFamily: V2_FONTS.display,
    fontSize: "clamp(1.6rem, 5vw, 2rem)",
    fontWeight: 700,
    color: V2_COLORS.ink,
    letterSpacing: "-0.5px",
    margin: "0 0 0.75rem",
  },
  body: { fontSize: "1rem", color: V2_COLORS.muted, lineHeight: 1.6, margin: "0 0 1.75rem" },
  cta: {
    display: "inline-block",
    fontFamily: V2_FONTS.body,
    fontWeight: 600,
    fontSize: "1rem",
    color: V2_COLORS.paper,
    background: V2_COLORS.ink,
    border: "none",
    cursor: "pointer",
    textDecoration: "none",
    padding: "0.85rem 2rem",
    borderRadius: 100,
    minHeight: 48,
  },
  error: { fontSize: "0.9375rem", color: "#C23F1F", lineHeight: 1.5, margin: "1.25rem 0 0" },
};
